import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { quoteApi } from '../../services/quoteApi';
import { transportReserveApi } from '../../services/transportReserveApi';
import { calculateEstimatedTransportReserve } from '../../shared/transportReserveSanitizer';
import { formatCurrency } from '../../utils/currency';
import { commercialApi, ApiCustomer, CustomerReferralEligibility } from '../../services/commercialApi';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { openQuoteRecord } from '../../services/recordNavigation';
import { ModalHeader, ModalShell, Button, InlineAlert } from '../common/ui';
import { appDialog } from '../../design-system';
import { Sparkles, Copy, FileText, X, ChevronDown, Gift, Tag, Plus } from 'lucide-react';
import { printingApi } from '../../services/printingApi';
import { QuickPrintJobModal, type QuickPrintJobDraft } from './QuickPrintJobModal';
import { aiApi, AiProposedAction } from '../../services/v2Api';
import { smartOpsApi, type ApiPromotion } from '../../services/smartOpsApi';
import { useFxRates } from '../../hooks/useFxRates';
import { CustomerBranchSelect, useCustomerBranches, withBranchNote } from '../common/CustomerBranchSelect';
import { FinancialAccountSelector, useFinancialAccounts } from '../common/FinancialAccountSelector';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

interface ChargeAdjustmentItem {
  id: string;
  label: string;
  kind: 'charge' | 'adjustment_add' | 'adjustment_credit';
  amount: number;
}

const CHARGE_PRESETS = [
  'Delivery / Freight',
  'Rush / Express Fee',
  'Design / Artwork',
  'Packaging & Handling',
] as const;

export interface QuotePrefillLine {
  itemId?: number | null;
  variantId?: number | null;
  variantName?: string | null;
  description: string;
  quantity: number | string;
  rate: number | string;
  unitCost?: number | string | null;
  taxable?: boolean;
  printSpec?: {
    paper?: string | null;
    substrate?: string | null;
    dimensions?: string | null;
    sidesOrColors?: string | null;
    finishing?: string | null;
    artworkProofStatus?: string | null;
    notes?: string | null;
  } | null;
  depositPercent?: number | string;
  preDeliveryInvoiceAllowed?: boolean;
}

/**
 * An existing quotation's current-version snapshot, used to open the creation
 * modal pre-filled (Duplicate flow): the user can adjust lines or change the
 * customer before saving a brand-new quotation. Nothing is persisted until
 * the user saves.
 */
export interface QuotePrefill {
  customerId: number;
  branchId?: number | null;
  title?: string | null;
  notes?: string | null;
  validUntil?: string | null;
  taxRate?: number | string | null;
  discountType?: 'amount' | 'percent' | null;
  discountValue?: number | string | null;
  otherCharges?: number | string | null;
  lines: QuotePrefillLine[];
}

type Line = {
  id: string;
  itemId: string;
  variantId?: number | null;
  variantName?: string | null;
  description: string;
  quantity: number;
  rate: number;
  taxable?: boolean;
  /** Null means cost is unknown/unavailable; never silently treat as zero. */
  unitCost: number | null;
  /**
   * A desk print job carried by this line. Its quantity/rate are fixed by the
   * costing preview and the job is posted to production before the invoice is
   * saved, so the two can never disagree.
   */
  quickPrint?: QuickPrintJobDraft;
  printSpec?: { paper?: string; substrate?: string; dimensions?: string; sidesOrColors?: string; finishing?: string; artworkProofStatus?: string; notes?: string } | null;
  depositPercent?: number;
  preDeliveryInvoiceAllowed?: boolean;
  priceOverride?: boolean;
  listPrice?: number | null;
  appliedPriceSource?: string | null;
  appliedRuleName?: string | null;
  appliedDiscountPct?: number | null;
};

type SearchItemVariant = {
  id: number;
  variantName: string;
  sku: string;
  cost: number;
  salesPrice: number;
  onHand: number;
};

type SearchItem = {
  id: string;
  name: string;
  price: number;
  onHand: number | null;
  unitCost: number | null;
  itemType: string;
  variants?: SearchItemVariant[];
};

type CreditProfile = {
  creditLimit: number | null;
  availableCredit: number | null;
  exposure: number;
  overLimit: boolean;
  creditHold: boolean;
};

const TERMS_OPTIONS: Array<{ label: string; days: number }> = [
  { label: 'Due on receipt', days: 0 },
  { label: 'Net 14', days: 14 },
  { label: 'Net 30', days: 30 },
  { label: 'Net 60', days: 60 },
];

const addDays = (iso: string, days: number): string => {
  const d = new Date(iso || new Date().toISOString().slice(0, 10));
  if (!Number.isNaN(d.getTime())) d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Fixed 4-decimal scale used for deterministic total calculation. */
const SCALE = 10000;
const to4 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * SCALE);

function newIdempotencyKey(): string {
  const c = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `inv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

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
        className="search-dropdown-input w-full min-w-0 flex-1 border-0 bg-transparent px-0 py-1.5 text-body text-slate-900 outline-none placeholder:text-slate-600 focus:ring-0 dark:text-white"
      />
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-pop dark:border-white/10 dark:bg-slate-900">
          {filtered.length === 0 && (
            <div className="px-3 py-2 text-caption text-slate-400">No matches</div>
          )}
          {filtered.map((it, i) => {
            const hasVariants = (it.variants?.length ?? 0) > 0;
            const variantPrices = (it.variants ?? [])
              .map(v => Number(v.salesPrice))
              .filter(n => Number.isFinite(n) && n > 0);
            const fromPrice = variantPrices.length > 0 ? Math.min(...variantPrices) : it.price;
            return (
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
                <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs text-slate-500 dark:text-slate-400">
                  <span>{hasVariants ? `From ${formatMoney(fromPrice)}` : formatMoney(it.price)}</span>
                  {hasVariants && <ChevronDown className="h-3 w-3 text-slate-400" aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const NewInvoiceModal: React.FC<{
  initialCustomerId?: number | null;
  mode?: 'invoice' | 'quote';
  open?: boolean;
  onClose?: () => void;
  /** Quote-mode only: an existing quotation to start from (Duplicate flow). */
  quotePrefill?: QuotePrefill | null;
}> = ({ initialCustomerId = null, mode: docMode = 'invoice', open: openProp, onClose: onCloseProp, quotePrefill = null }) => {
  const {
    isNewInvoiceOpen,
    setIsNewInvoiceOpen,
    setIsNewCustomerOpen,
    setCurrentView,
    newInvoiceMode,
    companyProfile,
    triggerShortcutNotice,
    showTransactionSuccess,
  } = useAccounting();
  const { hasPermission } = useAuth();
  const { baseCurrency, rateFor, loading: fxLoading } = useFxRates();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const open = openProp !== undefined ? openProp : isNewInvoiceOpen;
  const isQuoteMode = docMode === 'quote' || (openProp === undefined && newInvoiceMode === 'quote');
  const canReadTransportReserve = hasPermission('transport_reserve:read');

  const [customers, setCustomers] = useState<ApiCustomer[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Maker-checker: when the server demands approval it creates no document;
  // we keep the form (lines, discount, charges) and the approval id so the
  // retry posts exactly what was approved instead of a fresh manual re-entry.
  const [pendingApprovalId, setPendingApprovalId] = useState<number | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

  const [customerId, setCustomerId] = useState<string>('');
  const {
    branches: customerBranches,
    branchId: selectedBranchId,
    setBranchId: setSelectedBranchId,
    selectedBranch,
    loading: branchesLoading,
  } = useCustomerBranches(open ? customerId : '');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [terms, setTerms] = useState('Net 30');
  const [paymentTerms, setPaymentTerms] = useState<Array<{ name: string; netDays: number }>>([]);
  useEffect(() => {
    if (!open) return;
    commercialApi.listPaymentTerms().then(setPaymentTerms).catch(() => {});
  }, [open]);
  const termOptions = paymentTerms.length
    ? paymentTerms.map(t => ({ label: t.name, days: Number(t.netDays ?? 0) }))
    : TERMS_OPTIONS;
  const [dueDate, setDueDate] = useState('');
  // Duplicate prefill: title for the new quote (the modal has no title field;
  // notes double as the title for modal-created quotes) and a timer used to
  // apply a prefilled valid-until after the date/terms derivation settles.
  const prefillTitleRef = useRef('');
  const branchPrefillAppliedRef = useRef(false);
  const prefillDueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [notes, setNotes] = useState('');
  const [invoiceCurrency, setInvoiceCurrency] = useState('');

  const [lines, setLines] = useState<Line[]>([]);
  const [variantPickerItem, setVariantPickerItem] = useState<SearchItem | null>(null);
  // Keep the user's in-progress number separately from the persisted line
  // value. Coercing on every keystroke makes it impossible to clear or type a
  // multi-digit value reliably in controlled number inputs.
  const [lineNumberDrafts, setLineNumberDrafts] = useState<
    Record<string, Partial<Record<'quantity' | 'rate', string>>>
  >({});
  const [lastAdded, setLastAdded] = useState<SearchItem | null>(null);

  const [quickPrintOpen, setQuickPrintOpen] = useState(false);

  const [discountMode, setDiscountMode] = useState<'K' | '%'>('K');
  const [discountValue, setDiscountValue] = useState('');
  const [otherChargesEnabled, setOtherChargesEnabled] = useState(false);
  const [otherCharges, setOtherCharges] = useState('');
  const [adjustments, setAdjustments] = useState<ChargeAdjustmentItem[]>([]);
  const [adjLabel, setAdjLabel] = useState('');
  const [adjKind, setAdjKind] = useState<ChargeAdjustmentItem['kind']>('charge');
  const [adjAmount, setAdjAmount] = useState('');
  const [promotions, setPromotions] = useState<ApiPromotion[]>([]);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; name: string; discountAmount: number; promoId: number } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [taxPercent, setTaxPercent] = useState(0);
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const {
    accounts: financialAccounts,
    loading: financialAccountsLoading,
    error: financialAccountsError,
    reload: reloadFinancialAccounts,
  } = useFinancialAccounts(undefined, { includeUndepositedFallback: true });

  const [creditProfile, setCreditProfile] = useState<CreditProfile | null>(null);
  const [creditLoading, setCreditLoading] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [referralEligibility, setReferralEligibility] = useState<CustomerReferralEligibility | null>(null);
  const [referralPromptDismissed, setReferralPromptDismissed] = useState(false);
  const [applyReferralDiscount, setApplyReferralDiscount] = useState(false);
  const [reserveConfig, setReserveConfig] = useState<{ reservePercentage: number; loaded: boolean }>({
    reservePercentage: 0,
    loaded: false,
  });

  // A stable key for this creation attempt. Reused across retries; rotated only
  // after a confirmed success (or when a fresh modal is opened).
  const idemKeyRef = useRef<string>('');

  const catalog: SearchItem[] = useMemo(
    () =>
      items.map(i => ({
        id: String(i.id),
        name: i.name || i.sku || 'Item',
        price: Number(i.sales_price ?? i.salesPrice ?? 0),
        onHand:
          i.on_hand != null ? Number(i.on_hand) : i.onHand != null ? Number(i.onHand) : null,
        unitCost:
          i.bom_component_count != null && Number(i.bom_component_count) > 0 && i.bom_unit_cost != null
            ? Number(i.bom_unit_cost)
            : i.unit_cost != null
            ? Number(i.unit_cost)
            : i.unitCost != null
            ? Number(i.unitCost)
            : i.cost != null
            ? Number(i.cost)
            : null,
        itemType: String(i.item_type || i.type || ''),
        variants: Array.isArray(i.variants)
          ? i.variants.map((v: any) => ({
              id: Number(v.id),
              variantName: String(v.variant_name || v.name || ''),
              sku: String(v.sku || ''),
              cost: Number(v.unit_cost ?? v.cost ?? 0),
              salesPrice: Number(v.sales_price ?? v.salesPrice ?? 0),
              onHand: Number(v.on_hand ?? v.onHand ?? 0),
            }))
          : [],
      })),
    [items]
  );

  // Raw materials are non-invoiceable (they carry zero sales price and are
  // consumed via BOM roll-up on print jobs), so they must never appear in the
  // item/services search dropdowns on quote/invoice modals.
  const itemCatalog = useMemo(
    () => catalog.filter(c => !c.itemType.includes('service') && !c.itemType.includes('raw_material')),
    [catalog],
  );
  const serviceCatalog = useMemo(() => {
    const svc = catalog.filter(c => c.itemType.includes('service'));
    return svc.length ? svc : catalog.filter(c => !c.itemType.includes('raw_material'));
  }, [catalog]);

  const termsDays = (label: string) =>
    paymentTerms.find(t => t.name === label)?.netDays ??
    TERMS_OPTIONS.find(t => t.label === label)?.days ??
    30;
  useEffect(() => {
    setDueDate(addDays(date, termsDays(terms)));
  }, [date, terms]);

  // Deterministic reset whenever the modal opens.
  useEffect(() => {
    if (!open) return;
    // Duplicate flow: start from the source quotation's current version.
    const quotePre = isQuoteMode ? quotePrefill : null;
    if (prefillDueTimerRef.current) {
      clearTimeout(prefillDueTimerRef.current);
      prefillDueTimerRef.current = null;
    }
    branchPrefillAppliedRef.current = false;
    prefillTitleRef.current = quotePre?.title?.trim() ?? '';
    const dupStamp = Date.now();
    setLines(
      quotePre
        ? quotePre.lines.map((l, i) => ({
            id: `l-dup-${dupStamp}-${i}`,
            itemId: l.itemId != null ? String(l.itemId) : '',
            variantId: l.variantId ?? null,
            variantName: l.variantName ?? null,
            description: l.description,
            quantity: Number(l.quantity) || 0,
            rate: Number(l.rate) || 0,
            taxable: l.taxable,
            unitCost: l.unitCost == null ? null : Number(l.unitCost),
            printSpec: l.printSpec
              ? {
                  paper: l.printSpec.paper ?? undefined,
                  substrate: l.printSpec.substrate ?? undefined,
                  dimensions: l.printSpec.dimensions ?? undefined,
                  sidesOrColors: l.printSpec.sidesOrColors ?? undefined,
                  finishing: l.printSpec.finishing ?? undefined,
                  artworkProofStatus: l.printSpec.artworkProofStatus ?? undefined,
                  notes: l.printSpec.notes ?? undefined,
                }
              : null,
            depositPercent: l.depositPercent != null ? Number(l.depositPercent) : undefined,
            preDeliveryInvoiceAllowed: Boolean(l.preDeliveryInvoiceAllowed),
          }))
        : []
    );
    setInvoiceNumber('');
    setNotes(quotePre?.notes ?? '');
    setDiscountMode(quotePre?.discountType === 'percent' ? '%' : 'K');
    setDiscountValue(
      quotePre?.discountValue != null && Number(quotePre.discountValue) > 0 ? String(quotePre.discountValue) : ''
    );
    setOtherChargesEnabled(quotePre != null && Number(quotePre.otherCharges || 0) > 0);
    setOtherCharges(quotePre != null && Number(quotePre.otherCharges || 0) > 0 ? String(quotePre.otherCharges) : '');
    setAdjustments([]);
    setAdjLabel('');
    setAdjKind('charge');
    setAdjAmount('');
    setCouponInput('');
    setAppliedCoupon(null);
    setCouponError(null);
    setLastAdded(null);
    setError(null);
    setOverrideReason('');
    setCreditProfile(null);
    setReferralEligibility(null);
    setReferralPromptDismissed(false);
    setApplyReferralDiscount(false);
    setDate(new Date().toISOString().slice(0, 10));
    setTerms('Net 30');
    const rawTax = Number(companyProfile.salesTaxRate || 0);
    const taxPct = rawTax > 1 ? rawTax : rawTax * 100;
    setTaxPercent(Math.round(taxPct * 10) / 10);
    if (quotePre?.taxRate != null && Number.isFinite(Number(quotePre.taxRate))) {
      setTaxPercent(Number(quotePre.taxRate));
    }
    // A still-valid expiry from the source quote wins over the Net-30 default;
    // applied on a timer so the date/terms derivation above settles first.
    const preValid = quotePre?.validUntil ? String(quotePre.validUntil).slice(0, 10) : '';
    if (preValid && preValid > new Date().toISOString().slice(0, 10)) {
      prefillDueTimerRef.current = setTimeout(() => setDueDate(preValid), 0);
    }
    setMode('manual');
    setAiRequest('');
    setAiAction(null);
    setAiPreview([]);
    setAiError(null);
    setAiApplyConfirm(false);
    setQuickPrintOpen(false);
    setPendingApprovalId(null);
    setApprovalNotice(null);
    idemKeyRef.current = newIdempotencyKey();
    setLoading(true);
    // Show the real next document number (read-only preview; does not consume it).
    const nextScope =
      isQuoteMode
        ? 'quote'
        : newInvoiceMode === 'estimate'
        ? 'estimate'
        : newInvoiceMode === 'sales_receipt'
        ? 'sales_receipt'
        : 'invoice';
    Promise.resolve(commercialApi.getNextNumber?.(nextScope))
      .then(n => setInvoiceNumber(n || ''))
      .catch(() => setInvoiceNumber(''));
    setBankAccountId('');
    reloadFinancialAccounts();
    Promise.all([
      commercialApi.listCustomers().catch(() => [] as ApiCustomer[]),
      commercialApi.listInventory().catch(() => [] as any[]),
    ])
      .then(([custs, its]) => {
        setCustomers(custs);
        setItems(its);
        const prefillCustomer = quotePre?.customerId
          ? custs.find(c => Number(c.id) === Number(quotePre.customerId))
          : null;
        const pre =
          prefillCustomer ?? (initialCustomerId ? custs.find(c => Number(c.id) === Number(initialCustomerId)) : null);
        const firstCustomer = pre ?? custs[0] ?? null;
        setCustomerId(firstCustomer ? String(firstCustomer.id) : '');
        setInvoiceCurrency(firstCustomer?.currencyCode || baseCurrency || '');
        setLoading(false);
      })
      .catch(err => {
        setError(err?.message || 'Failed to load data');
        setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Duplicate prefill: select the source quote's branch once the branch list
  // for the prefilled customer has loaded (the hook resets selection whenever
  // the customer changes, so this must apply after that settles).
  useEffect(() => {
    if (!open || branchPrefillAppliedRef.current) return;
    const wanted = isQuoteMode ? quotePrefill?.branchId : null;
    if (!wanted || customerId !== String(quotePrefill?.customerId)) return;
    if (customerBranches.some(b => Number(b.id) === Number(wanted))) {
      branchPrefillAppliedRef.current = true;
      setSelectedBranchId(String(wanted));
    }
  }, [open, isQuoteMode, quotePrefill, customerId, customerBranches, setSelectedBranchId]);

  // Keep invoice currency aligned with authoritative company/customer currency.
  useEffect(() => {
    if (!open) return;
    const customerCurrency = customers.find(c => String(c.id) === customerId)?.currencyCode;
    const resolved = customerCurrency || baseCurrency || '';
    if (resolved && resolved !== invoiceCurrency) {
      setInvoiceCurrency(resolved);
    }
  }, [open, customers, customerId, baseCurrency, invoiceCurrency]);

  // Load the authoritative credit profile whenever the selected customer changes.
  useEffect(() => {
    if (!open || !customerId) {
      setCreditProfile(null);
      return;
    }
    let cancelled = false;
    setCreditLoading(true);
    commercialApi
      .getCustomerCreditProfile(Number(customerId))
      .then(p => {
        if (cancelled) return;
        setCreditProfile({
          creditLimit: p?.creditLimit ?? null,
          availableCredit: p?.availableCredit ?? null,
          exposure: Number(p?.exposure ?? 0),
          overLimit: Boolean(p?.overLimit),
          creditHold: Boolean(p?.creditHold),
        });
      })
      .catch(() => {
        if (!cancelled) setCreditProfile(null);
      })
      .finally(() => {
        if (!cancelled) setCreditLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, open]);

  // Check whether a newly added customer has an active referrer eligible for first-invoice referral discount.
  useEffect(() => {
    if (!open || !customerId || isQuoteMode || newInvoiceMode === 'estimate') {
      setReferralEligibility(null);
      setReferralPromptDismissed(false);
      setApplyReferralDiscount(false);
      return;
    }
    let cancelled = false;
    setReferralPromptDismissed(false);
    setApplyReferralDiscount(false);
    const fetchEligibility = commercialApi.getCustomerReferralEligibility;
    if (typeof fetchEligibility !== 'function') {
      setReferralEligibility(null);
      return;
    }
    fetchEligibility(Number(customerId))
      .then(res => {
        if (!cancelled) setReferralEligibility(res ?? null);
      })
      .catch(() => {
        if (!cancelled) setReferralEligibility(null);
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, open, isQuoteMode, newInvoiceMode]);

  // Internal-only Transport Reserve percentage estimation (Quotation modal ONLY; never fetched for invoices/receipts).
  useEffect(() => {
    if (!open || !isQuoteMode || !canReadTransportReserve) {
      setReserveConfig(prev => (prev.loaded || prev.reservePercentage !== 0 ? { reservePercentage: 0, loaded: false } : prev));
      return;
    }
    let cancelled = false;
    transportReserveApi
      .getSettings()
      .then(res => {
        if (!cancelled) {
          setReserveConfig({
            reservePercentage: Number(res?.settings?.reservePercentage ?? 0),
            loaded: true,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setReserveConfig({ reservePercentage: 0, loaded: false });
      });
    return () => {
      cancelled = true;
    };
  }, [open, isQuoteMode, canReadTransportReserve]);

  // Server-authoritative customer-specific / volume / promo pricing resolution.
  // Never hardcodes pricing formulas or customer categories in the frontend.
  const pricingSignature = useMemo(
    () =>
      lines
        .filter(l => l.itemId && !l.quickPrint && !l.priceOverride)
        .map(l => `${l.id}:${l.itemId}:${l.variantId ?? ''}:${l.quantity}`)
        .join('|'),
    [lines]
  );

  useEffect(() => {
    if (!open || !customerId || !pricingSignature) return;
    if (typeof commercialApi.resolveBatchPrices !== 'function') return;
    const targets = lines.filter(l => l.itemId && !l.quickPrint && !l.priceOverride);
    if (targets.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      commercialApi
        .resolveBatchPrices({
          customerId: Number(customerId),
          asOfDate: date || undefined,
          lines: targets.map(l => ({
            itemId: Number(l.itemId),
            variantId: l.variantId ?? null,
            quantity: l.quantity,
          })),
        })
        .then(results => {
          if (cancelled) return;
          setLines(prev =>
            prev.map(line => {
              const idx = targets.findIndex(t => t.id === line.id);
              if (idx < 0 || line.priceOverride) return line;
              const resolved = results[idx];
              if (!resolved) return line;
              if (
                line.rate === resolved.resolvedPrice &&
                line.appliedRuleName === resolved.appliedRuleName &&
                line.appliedPriceSource === resolved.appliedSource
              ) {
                return line;
              }
              return {
                ...line,
                rate: resolved.resolvedPrice,
                listPrice: resolved.listPrice,
                appliedPriceSource: resolved.appliedSource,
                appliedRuleName: resolved.appliedRuleName,
                appliedDiscountPct: resolved.discountPct,
              };
            })
          );
        })
        .catch(() => {
          // Keep existing displayed rates if offline; server recalculates on save.
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customerId, date, pricingSignature]);

  const [aiRequest, setAiRequest] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiAction, setAiAction] = useState<AiProposedAction | null>(null);
  const [aiPreview, setAiPreview] = useState<Array<{ description: string; quantity: number; rate: number; taxable: boolean }>>([]);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiApplyConfirm, setAiApplyConfirm] = useState(false);
  const [mode, setMode] = useState<'manual' | 'ai'>('manual');

  // Load real active promotions/coupons when the user enables Other charges & adjustments.
  useEffect(() => {
    if (!open || !otherChargesEnabled) return;
    let cancelled = false;
    smartOpsApi
      .listPromotions()
      .then(res => {
        if (!cancelled) {
          const active = (res?.promotions || []).filter(p => p.isActive);
          setPromotions(active);
        }
      })
      .catch(() => {
        if (!cancelled) setPromotions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, otherChargesEnabled]);

  if (!open) return null;

  const close = () => {
    onCloseProp?.();
    setIsNewInvoiceOpen(false);
  };
  const selectedCustomer = customers.find(c => String(c.id) === customerId);
  const currency = invoiceCurrency || companyProfile.currency || 'K';
  const fmt = (n: number) => formatCurrency(Number.isFinite(n) ? n : 0, currency);

  const currencyKnown = Boolean(currency) && Boolean(baseCurrency);
  const isForeign = currencyKnown && currency !== baseCurrency;
  const fxRate = isForeign ? rateFor(currency) : 1;
  const currencyReady = currencyKnown && (!isForeign || (fxRate != null && fxRate > 0));

  const isExempt = Boolean(
    selectedCustomer?.isTaxExempt &&
      (selectedCustomer as any).taxExemptionValid !== false &&
      (!(selectedCustomer as any).taxExemptionExpiry ||
        (selectedCustomer as any).taxExemptionExpiry >= date)
  );

  const aiDraft = async () => {
    if (!customerId) { setAiError('Select a customer first.'); return; }
    if (!aiRequest.trim()) { setAiError('Describe the invoice items first.'); return; }
    setAiBusy(true); setAiError(null); setAiAction(null); setAiPreview([]);
    try {
      const res = await aiApi.proposeInvoice({ customerId: Number(customerId), request: aiRequest.trim() });
      setAiAction(res.action);
      setAiPreview(res.preview);
      setAiApplyConfirm(false);
    } catch (err: any) {
      setAiError(err?.message || 'AI invoice draft failed');
    } finally {
      setAiBusy(false);
    }
  };

  // AI never creates the invoice. It only fills the ordinary form, which the
  // user then saves through the normal (validated, idempotent) path.
  const applyAiDraft = (mode: 'replace' | 'append') => {
    const drafted: Line[] = aiPreview.map((l, i) => ({
      id: `l-ai-${Date.now()}-${i}`,
      itemId: '',
      description: l.description,
      quantity: l.quantity,
      rate: l.rate,
      unitCost: null,
    }));
    setLines(prev => {
      const base = mode === 'append' ? prev.filter(l => l.description.trim().length > 0) : [];
      return [...base, ...drafted];
    });
    setAiAction(null);
    setAiPreview([]);
    setAiRequest('');
    setAiApplyConfirm(false);
    setMode('manual');
  };

  const addItem = (item: SearchItem, variant: SearchItemVariant | null = null) => {
    setLines(prev => {
      const existing = prev.find(
        l =>
          l.itemId === String(item.id) &&
          (variant ? Number(l.variantId) === variant.id : !l.variantId)
      );
      if (existing) {
        return prev.map(l => (l.id === existing.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          id: `l-${Date.now()}-${item.id}-${variant ? variant.id : 'base'}`,
          itemId: String(item.id),
          variantId: variant ? variant.id : null,
          variantName: variant ? variant.variantName : null,
          description: variant ? `${item.name} — ${variant.variantName}` : item.name,
          quantity: 1,
          rate: variant && variant.salesPrice > 0 ? variant.salesPrice : item.price,
          unitCost: variant ? variant.cost : item.unitCost,
        },
      ];
    });
    setLastAdded(item);
  };

  // Products with variants always go through the picker popup first; the
  // chosen variant then goes straight into the lines table (no per-line
  // variant dropdown).
  const handlePickItem = (item: SearchItem) => {
    if (item.variants && item.variants.length > 0) {
      setVariantPickerItem(item);
    } else {
      addItem(item);
    }
  };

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
    setLines(prev =>
      prev.map(l =>
        l.id === id
          ? {
              ...l,
              ...patch,
              ...(patch.rate !== undefined && patch.priceOverride === undefined
                ? { priceOverride: true }
                : {}),
            }
          : l
      )
    );
  };
  const setLineNumberDraft = (id: string, field: 'quantity' | 'rate', value: string) => {
    setLineNumberDrafts(prev => ({
      ...prev,
      [id]: { ...prev[id], [field]: value },
    }));
  };
  const commitLineNumber = (id: string, field: 'quantity' | 'rate', fallback: number) => {
    const raw = lineNumberDrafts[id]?.[field];
    if (raw === undefined) return;
    const parsed = Number(raw);
    const value =
      field === 'quantity'
        ? Math.max(1, Number.isFinite(parsed) ? parsed : fallback)
        : Math.max(0, Number.isFinite(parsed) ? parsed : fallback);
    updateLine(id, { [field]: value });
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

  const rawDiscount = Math.max(0, Number(discountValue) || 0);
  const discountExceedsSubtotal = discountMode === 'K' && rawDiscount > subtotal && subtotal > 0;
  const effectiveDiscountPercent = discountMode === '%' ? Math.min(100, rawDiscount) : 0;
  let discountAmount =
    rawDiscount <= 0
      ? 0
      : Math.min(
          subtotal,
          Math.max(0, discountMode === '%' ? (subtotal * effectiveDiscountPercent) / 100 : rawDiscount)
        );
  if (
    applyReferralDiscount &&
    referralEligibility?.maxRefereeDiscountPerOrder != null &&
    referralEligibility.maxRefereeDiscountPerOrder > 0
  ) {
    discountAmount = Math.min(discountAmount, referralEligibility.maxRefereeDiscountPerOrder);
  }

  const addedAdjustmentsTotal = otherChargesEnabled
    ? adjustments
        .filter(a => a.kind === 'charge' || a.kind === 'adjustment_add')
        .reduce((s, a) => s + Math.max(0, Number(a.amount) || 0), 0)
    : 0;
  const creditAdjustmentsTotal = otherChargesEnabled
    ? adjustments
        .filter(a => a.kind === 'adjustment_credit')
        .reduce((s, a) => s + Math.max(0, Number(a.amount) || 0), 0)
    : 0;
  const couponDiscountValue = appliedCoupon ? Math.max(0, appliedCoupon.discountAmount) : 0;

  const baseOtherChargesValue = otherChargesEnabled ? Math.max(0, Number(otherCharges) || 0) : 0;
  const otherChargesValue = Math.round((baseOtherChargesValue + addedAdjustmentsTotal) * 100) / 100;
  const totalDiscountApplied = Math.min(
    subtotal,
    Math.round((discountAmount + creditAdjustmentsTotal + couponDiscountValue) * 100) / 100
  );
  const net = subtotal - totalDiscountApplied + otherChargesValue;
  const taxRate = isExempt ? 0 : Math.max(0, taxPercent) / 100;
  const taxAmount = Math.max(0, net) * taxRate;
  const total = Math.max(0, net) + taxAmount;
  const grossProfit = costKnown ? net - cost : null;
  const grossMarginPct = costKnown && grossProfit != null && net > 0 ? (grossProfit / net) * 100 : null;
  const netBaseForReserve = Math.max(0, isForeign ? (fxRate ? net * fxRate : 0) : Math.max(0, net));
  const estimatedTransportReserve =
    isQuoteMode && canReadTransportReserve && reserveConfig.loaded
      ? calculateEstimatedTransportReserve(netBaseForReserve, reserveConfig.reservePercentage)
      : 0;

  const totalQty = lines.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  const validLineCount = lines.filter(l => l.description.trim().length > 0).length;
  const unitsLeft = (() => {
    if (!lastAdded || lastAdded.onHand == null) return null;
    const inCart = lines
      .filter(l => l.itemId === lastAdded.id)
      .reduce((s, l) => s + l.quantity, 0);
    return Math.max(0, lastAdded.onHand - inCart);
  })();

  const projectedBase = isForeign ? total * (fxRate || 1) : total;
  const overLimit = Boolean(
    !isExempt &&
      creditProfile &&
      creditProfile.creditLimit != null &&
      (creditProfile.availableCredit != null
        ? projectedBase > creditProfile.availableCredit
        : projectedBase > creditProfile.creditLimit)
  );

  const addAdjustmentItem = (overrideLabel?: string, overrideKind?: ChargeAdjustmentItem['kind']) => {
    const label = (overrideLabel ?? adjLabel).trim();
    const kind = overrideKind ?? adjKind;
    const amt = Math.max(0, Number(adjAmount) || 0);
    if (!label || amt <= 0) return;
    setAdjustments(prev => [...prev, { id: `adj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label, kind, amount: Math.round(amt * 100) / 100 }]);
    setAdjLabel('');
    setAdjAmount('');
  };

  const applyCouponByCode = (rawCode: string) => {
    const code = rawCode.trim().toUpperCase();
    setCouponError(null);
    if (!code) {
      setCouponError('Enter a coupon or promotion code.');
      return;
    }
    const promo = promotions.find(p => String(p.code || '').trim().toUpperCase() === code);
    if (!promo) {
      setCouponError(`Code "${code}" not found or inactive.`);
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    if (promo.startsAt && promo.startsAt.slice(0, 10) > today) {
      setCouponError(`Coupon "${code}" starts on ${promo.startsAt.slice(0, 10)}.`);
      return;
    }
    if (promo.endsAt && promo.endsAt.slice(0, 10) < today) {
      setCouponError(`Coupon "${code}" expired on ${promo.endsAt.slice(0, 10)}.`);
      return;
    }
    if (promo.usageLimit != null && promo.usageCount >= promo.usageLimit) {
      setCouponError(`Coupon "${code}" has reached its usage limit.`);
      return;
    }
    if (promo.minOrderAmount > 0 && subtotal < promo.minOrderAmount) {
      setCouponError(`Requires minimum subtotal of ${fmt(promo.minOrderAmount)}.`);
      return;
    }
    let disc = 0;
    if (promo.discountType === 'percent') {
      disc = subtotal * (Math.max(0, promo.discountValue) / 100);
      if (promo.maxDiscountAmount != null && promo.maxDiscountAmount > 0) {
        disc = Math.min(disc, promo.maxDiscountAmount);
      }
    } else if (promo.discountType === 'fixed_amount') {
      disc = Math.max(0, promo.discountValue);
    } else {
      setCouponError(`"${promo.discountType}" promotions apply per item; adjust line rates manually.`);
      return;
    }
    disc = Math.min(subtotal, Math.round(disc * 100) / 100);
    if (disc <= 0) {
      setCouponError('Coupon computes zero discount for the current subtotal.');
      return;
    }
    setAppliedCoupon({ code: promo.code, name: promo.name, discountAmount: disc, promoId: promo.id });
    setCouponInput(promo.code);
  };

  const buildNotesWithAdjustments = () => {
    const parts: string[] = [];
    if (notes.trim()) parts.push(notes.trim());
    if (otherChargesEnabled && adjustments.length > 0) {
      const summary = adjustments
        .map(a => `${a.label}: ${a.kind === 'adjustment_credit' ? '-' : '+'}${fmt(a.amount)}`)
        .join('; ');
      parts.push(`Charges/Adjustments: ${summary}`);
    }
    if (appliedCoupon) {
      parts.push(`Coupon Applied: ${appliedCoupon.code} (${appliedCoupon.name}, -${fmt(appliedCoupon.discountAmount)})`);
    }
    return withBranchNote(parts.join('\n'), selectedBranch);
  };

  const buildEffectiveDiscountPayload = (): Record<string, string> => {
    const combinedExtras = creditAdjustmentsTotal + couponDiscountValue;
    if (combinedExtras > 0) {
      return totalDiscountApplied > 0
        ? { discountType: 'amount', discountValue: String(totalDiscountApplied) }
        : {};
    }
    if (rawDiscount > 0) {
      return {
        discountType: discountMode === '%' ? 'percent' : 'amount',
        discountValue: String(discountMode === '%' ? effectiveDiscountPercent : rawDiscount),
      };
    }
    return {};
  };

  const isDirty =
    validLineCount > 0 ||
    notes.trim().length > 0 ||
    discountValue.trim().length > 0 ||
    adjustments.length > 0 ||
    Boolean(appliedCoupon) ||
    (otherChargesEnabled && otherCharges.trim().length > 0) ||
    lines.some(l => Boolean(l.quickPrint));

  const beforeClose = async () => {
    if (!isDirty || submitting) return true;
    return appDialog.confirm({
      title: 'Discard unsaved invoice?',
      message: 'You have unsaved line items or notes on this invoice. Discard your changes and close?',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      destructive: true,
    });
  };

  const submitQuote = async () => {
    if (!customerId || validLineCount === 0) return;
    if (discountExceedsSubtotal) {
      setError('Discount cannot exceed subtotal.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payloadLines = lines
        .filter(l => l.description.trim().length > 0)
        .map(l => ({
          itemId: l.itemId ? Number(l.itemId) : null,
          variantId: l.variantId ?? null,
          variantName: l.variantName ?? null,
          description: l.description.trim() || 'Printing Service / Product',
          quantity: String(l.quantity),
          rate: String(Number(Math.max(0, Number(l.rate) || 0).toFixed(4))),
          taxable: l.taxable ?? !isExempt,
          printSpec: l.printSpec || null,
          depositPercent: l.depositPercent ?? 0,
          preDeliveryInvoiceAllowed: Boolean(l.preDeliveryInvoiceAllowed) || Number(l.depositPercent ?? 0) > 0,
        }));
      const validUntilDate = dueDate || date;
      const quoteTitle = prefillTitleRef.current || notes?.trim() || 'Quotation';
      const q: any = await (quoteApi as any).create({
        customerId: Number(customerId),
        ...(selectedBranch ? { branchId: selectedBranch.id, branchName: selectedBranch.branchName } : {}),
        title: quoteTitle,
        validUntil: validUntilDate,
        taxRate: String(Math.max(0, taxPercent)),
        ...buildEffectiveDiscountPayload(),
        ...(otherChargesValue > 0 ? { otherCharges: String(otherChargesValue) } : {}),
        notes: buildNotesWithAdjustments(),
        lines: payloadLines,
      });
      const quoteId = q?.id || q?.quote?.id || undefined;
      const quoteNum = q?.quote_number || q?.quote?.quote_number || 'Recorded';
      window.dispatchEvent(new CustomEvent(ACCOUNTING_UPDATED_EVENT));
      if (openProp === undefined) {
        if (quoteId || (quoteNum && quoteNum !== 'Recorded')) {
          openQuoteRecord({ recordId: quoteId, recordNumber: quoteNum !== 'Recorded' ? quoteNum : undefined });
        }
        setCurrentView?.('quotes');
      }
      triggerShortcutNotice?.(`Created Quotation ${quoteNum !== 'Recorded' ? quoteNum : ''}`.trim());
      showTransactionSuccess?.({
        title: 'Quotation Created Successfully',
        subtitle: 'Saved to Quotations and ready to send or convert to a sales order.',
        documentType: 'Quotation',
        documentNumber: quoteNum,
        amountLabel: fmt(total),
        statusLabel: 'Draft',
        details: [
          { label: 'Customer', value: selectedCustomer?.companyName || '—', emphasis: true },
          ...(selectedBranch ? [{ label: 'Branch', value: selectedBranch.branchName }] : []),
          { label: 'Valid Until', value: validUntilDate, mono: true },
          { label: 'Line Items', value: `${validLineCount} item${validLineCount === 1 ? '' : 's'}` },
          ...(notes.trim() ? [{ label: 'Notes', value: notes.trim() }] : []),
        ],
        sendPayload: {
          documentType: 'Quotation',
          documentNumber: quoteNum,
          title: quoteTitle,
          documentKind: 'quote',
          documentId: quoteId,
          customerId: Number(customerId),
          sourceModule: 'new_invoice_modal_quote',
          recipientName: selectedCustomer?.companyName,
          recipientEmail: selectedCustomer?.email || undefined,
          recipientPhone: selectedCustomer?.phone || undefined,
          amountLabel: fmt(total),
          statusLabel: 'Draft',
          dateLabel: date,
          onCustomSend: quoteId
            ? async () => {
                await quoteApi.setStatus(Number(quoteId), 'sent');
                window.dispatchEvent(new CustomEvent(ACCOUNTING_UPDATED_EVENT));
              }
            : undefined,
        },
      });
      close();
    } catch (e: any) {
      setError(e?.message || 'Failed to create quotation');
    } finally {
      setSubmitting(false);
    }
  };

  const canSave = Boolean(customerId) && validLineCount > 0 && currencyReady && !loading;

  const isEstimate = !isQuoteMode && newInvoiceMode === 'estimate';
  const isReceiptDefault = !isQuoteMode && newInvoiceMode === 'sales_receipt';

  const submitEstimate = async () => {
    if (!customerId || validLineCount === 0 || !currencyReady) return;
    if (discountExceedsSubtotal) {
      setError('Discount cannot exceed subtotal.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payloadLines = lines
        .map(l => ({ l }))
        .filter(({ l }) => l.description.trim().length > 0)
        .map(({ l }) => ({
          itemId: l.itemId ? Number(l.itemId) : null,
          variantId: l.variantId ?? null,
          variantName: l.variantName ?? null,
          description: l.description.trim() || 'Printing Service / Product',
          quantity: String(l.quantity),
          rate: String(l.rate),
          unitCost: String(l.unitCost || 0),
          taxable: !isExempt,
        }));
      const est = await commercialApi.createEstimate({
        customerId: Number(customerId),
        ...(selectedBranch ? { branchId: selectedBranch.id, branchName: selectedBranch.branchName } : {}),
        estimateDate: date,
        taxRate: String(Math.max(0, taxPercent)),
        ...buildEffectiveDiscountPayload(),
        ...(otherChargesValue > 0 ? { otherCharges: String(otherChargesValue) } : {}),
        isTaxExempt: isExempt,
        currencyCode: currency,
        exchangeRate: isForeign ? String(fxRate) : '1',
        notes: buildNotesWithAdjustments(),
        lines: payloadLines,
      } as any);
      const estNum = (est as any).estimateNumber || 'Recorded';
      triggerShortcutNotice?.(`Created Estimate ${(est as any).estimateNumber}`);
      showTransactionSuccess?.({
        title: 'Estimate Created Successfully',
        subtitle: 'Saved to customer estimates and ready for review.',
        documentType: 'Estimate',
        documentNumber: estNum,
        amountLabel: fmt(total),
        statusLabel: 'Pending',
        details: [
          { label: 'Customer', value: selectedCustomer?.companyName || '—', emphasis: true },
          ...(selectedBranch ? [{ label: 'Branch', value: selectedBranch.branchName }] : []),
          { label: 'Estimate Date', value: date, mono: true },
          { label: 'Line Items', value: `${validLineCount} item${validLineCount === 1 ? '' : 's'}` },
          ...(notes.trim() ? [{ label: 'Notes', value: notes.trim() }] : []),
        ],
        sendPayload: {
          documentType: 'Estimate',
          documentNumber: estNum,
          documentKind: 'estimate',
          documentId: (est as any)?.id || undefined,
          customerId: Number(customerId),
          sourceModule: 'new_invoice_modal_estimate',
          recipientName: selectedCustomer?.companyName,
          recipientEmail: selectedCustomer?.email || undefined,
          recipientPhone: selectedCustomer?.phone || undefined,
          amountLabel: fmt(total),
          statusLabel: 'Pending',
          dateLabel: date,
        },
      });
      setPendingApprovalId(null);
      setApprovalNotice(null);
      idemKeyRef.current = newIdempotencyKey();
      setIsNewInvoiceOpen(false);
    } catch (e: any) {
      setError(e?.message || 'Failed to create estimate');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSave = async (isSalesReceipt: boolean) => {
    if (!customerId || validLineCount === 0 || !currencyReady) return;
    if (discountExceedsSubtotal) {
      setError('Discount cannot exceed subtotal.');
      return;
    }
    if (isSalesReceipt && !bankAccountId) {
      setError('Select a Payment Method to record payment.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const postedJobs: number[] = [];
    try {
      // The document-level discount reduces revenue per line, so the desk job's
      // selling price is posted net of it. Otherwise the job's reported margin
      // would ignore the discount the customer actually received.
      const discountFraction = subtotal > 0 ? Math.min(1, discountAmount / subtotal) : 0;

      // Desk print jobs are posted to production first (material issue to WIP), so
      // the invoice bills real cost instead of inventing one. If a later step
      // fails the jobs stay in WIP and can be billed again rather than silently
      // losing their stock movement. Keys are stable across retries.
      for (const line of lines) {
        if (!line.quickPrint) continue;
        const draft = line.quickPrint;
        const { job } = await printingApi.postQuickPrintJob({
          jobType: draft.jobType,
          customerId: Number(customerId),
          title: draft.title,
          pages: draft.pages,
          copies: draft.copies,
          printSide: draft.printSide,
          rawPaperItemId: Number(draft.rawPaperItemId),
          rawTonerItemId: Number(draft.rawTonerItemId),
          typingFeeMode: 'per_page',
          typingFeeRate: draft.jobType === 'type_and_printing' ? draft.extraCostPerPage : 0,
          manualSellingPricePerSheet:
            Math.round(draft.sellingPricePerSheet * (1 - discountFraction) * 10000) / 10000,
          jobDate: draft.date,
          notes: draft.notes ?? null,
          idempotencyKey: `inv-quick-${line.id}`,
        });
        const jobId = Number(job?.id);
        if (Number.isInteger(jobId) && jobId > 0) postedJobs.push(jobId);
      }

      const payloadLines = lines
        .filter(l => l.description.trim().length > 0)
        .map(l => ({
          itemId: l.itemId ? Number(l.itemId) : null,
          variantId: l.variantId ?? null,
          variantName: l.variantName ?? null,
          description: l.description.trim() || 'Printing Service / Product',
          quantity: String(l.quantity),
          rate: String(Number(Math.max(0, Number(l.rate) || 0).toFixed(4))),
          unitCost: String(l.unitCost || 0),
          taxable: !isExempt,
          priceOverride: Boolean(l.priceOverride),
        }));

      const payload: any = {
        customerId: Number(customerId),
        ...(selectedBranch ? { branchId: selectedBranch.id, branchName: selectedBranch.branchName } : {}),
        invoiceDate: date,
        dueDate,
        terms,
        taxRate: String(Math.max(0, taxPercent)),
        ...buildEffectiveDiscountPayload(),
        ...(otherChargesValue > 0 ? { otherCharges: String(otherChargesValue) } : {}),
        ...(applyReferralDiscount ? { applyReferralDiscount: true } : {}),
        isTaxExempt: isExempt,
        isSalesReceipt,
        currencyCode: currency,
        exchangeRate: isForeign ? String(fxRate) : '1',
        notes: buildNotesWithAdjustments(),
        lines: payloadLines,
        idempotencyKey: idemKeyRef.current,
        ...(pendingApprovalId ? { approvalRequestId: pendingApprovalId } : {}),
      };
      if (!isSalesReceipt && invoiceNumber.trim()) payload.invoiceNumber = invoiceNumber.trim();
      if (isSalesReceipt) payload.depositToAccountId = Number(bankAccountId);
      if (overLimit && overrideReason.trim()) payload.creditOverrideReason = overrideReason.trim();

      const inv = await commercialApi.createInvoice(payload);
      if ((inv as any).approvalRequired) {
        const reqId = Number((inv as any).approvalRequest?.id);
        if (Number.isInteger(reqId) && reqId > 0) setPendingApprovalId(reqId);
        setApprovalNotice(
          `Approval requested${Number.isInteger(reqId) && reqId > 0 ? ` (#${reqId})` : ''} — this document needs maker-checker approval before posting. Once approved, click Save & Finalise again: your lines, discount and charges are kept exactly as approved.`
        );
        triggerShortcutNotice?.((inv as any).message || 'This invoice requires approval before it is posted.');
        // Keep the modal open with the form intact and the same idempotency
        // key: the retry must post the approved payload, not a re-entry.
        return;
      }

      // Bill each posted desk job against this invoice: relieves its WIP to COGS
      // once and ties that cost to the invoice.
      for (const jobId of postedJobs) {
        try {
          await printingApi.linkJobInvoice(jobId, inv.id);
        } catch (linkErr: any) {
          setError(
            `Invoice ${inv.invoiceNumber} was created but print job #${jobId} could not be linked: ${
              linkErr?.message || 'unknown error'
            }`
          );
        }
      }

      const finalAmount = fmt(Number(inv.total) || total);
      triggerShortcutNotice?.(
        `${isSalesReceipt ? 'Payment recorded' : 'Invoice created'} · ${inv.invoiceNumber} · ${finalAmount}`
      );
      showTransactionSuccess?.({
        title: isSalesReceipt ? 'Sales Receipt Recorded Successfully' : 'Invoice Created Successfully',
        subtitle: isSalesReceipt
          ? 'Payment deposited and posted to the General Ledger.'
          : 'Posted to Accounts Receivable & General Ledger.',
        documentType: isSalesReceipt ? 'Sales Receipt' : 'Invoice',
        documentNumber: inv.invoiceNumber,
        amountLabel: finalAmount,
        statusLabel: isSalesReceipt ? 'Paid' : 'Posted',
        details: [
          { label: 'Customer', value: selectedCustomer?.companyName || '—', emphasis: true },
          ...(selectedBranch ? [{ label: 'Branch', value: selectedBranch.branchName }] : []),
          { label: isSalesReceipt ? 'Receipt Date' : 'Invoice Date', value: date, mono: true },
          ...(!isSalesReceipt && dueDate ? [{ label: 'Due Date', value: dueDate, mono: true }] : []),
          ...(!isSalesReceipt && terms ? [{ label: 'Terms', value: terms }] : []),
          { label: 'Line Items', value: `${validLineCount} item${validLineCount === 1 ? '' : 's'}` },
          ...(postedJobs.length > 0 ? [{ label: 'Linked Print Jobs', value: `${postedJobs.length} job${postedJobs.length === 1 ? '' : 's'}` }] : []),
        ],
        sendPayload: {
          documentType: isSalesReceipt ? 'Sales Receipt' : 'Invoice',
          documentNumber: inv.invoiceNumber,
          documentKind: isSalesReceipt ? 'sales_receipt' : 'invoice',
          documentId: inv.id,
          customerId: Number(customerId),
          sourceModule: 'new_invoice_modal',
          recipientName: selectedCustomer?.companyName,
          recipientEmail: selectedCustomer?.email || undefined,
          recipientPhone: selectedCustomer?.phone || undefined,
          amountLabel: finalAmount,
          statusLabel: isSalesReceipt ? 'Paid' : 'Open',
          dateLabel: date,
        },
      });
      setPendingApprovalId(null);
      setApprovalNotice(null);
      idemKeyRef.current = newIdempotencyKey();
      setIsNewInvoiceOpen(false);
    } catch (err: any) {
      const suffix = postedJobs.length
        ? ` Print jobs #${postedJobs.join(', #')} were posted to production WIP and still need billing. The invoice was not created; retry to finish.`
        : '';
      setError((err?.message || 'Invoice creation failed') + suffix);
    } finally {
      setSubmitting(false);
    }
  };

  const saveDisabled = submitting || !canSave || discountExceedsSubtotal;

  return (
    <>
    <ModalShell
      open={open}
      onClose={close}
      beforeClose={beforeClose}
      size="4xl"
      titleId="invoice-modal-title"
      className="create-invoice-modal min-[600px]:!max-w-[1040px]"
    >
      <ModalHeader
        title={isQuoteMode ? 'New Quotation' : isReceiptDefault ? 'Create Sales Receipt' : 'Create Invoice'}
        subtitle={
          isQuoteMode
            ? 'Quote a customer for printing products or services'
            : isReceiptDefault
              ? 'Record an instant paid customer receipt'
              : 'Bill a customer for printing products or services'
        }
        icon={<FileText className="h-4 w-4" />}
        onClose={() => {
          void (async () => {
            if (await beforeClose()) close();
          })();
        }}
        titleId="invoice-modal-title"
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto min-[900px]:flex-row min-[900px]:overflow-hidden">
        {/* Sidebar */}
        <aside className="space-y-3 border-b border-slate-200 bg-slate-50/70 p-4 min-[600px]:px-5 min-[600px]:py-3.5 text-body dark:border-white/[0.08] dark:bg-slate-900/50 min-[900px]:min-h-0 min-[900px]:w-[290px] min-[900px]:shrink-0 min-[900px]:overflow-y-auto min-[900px]:border-b-0 min-[900px]:border-r">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Customer</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <div>
              <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="inv-customer">
                Bill to <span className="text-rose-600 dark:text-rose-400">*</span>
              </label>
              <select
                id="inv-customer"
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
              id="inv-customer-branch"
              label="Branch / Sub-branch"
              branches={customerBranches}
              value={selectedBranchId}
              onChange={setSelectedBranchId}
              loading={branchesLoading}
              disabled={loading}
            />
            {selectedCustomer && (
              <div className="surface border-l-[3px] border-l-brand-600 p-3 text-caption">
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
                {creditProfile && creditProfile.creditLimit != null && (
                  <div className="mt-1.5 space-y-1 text-2xs text-slate-500 dark:text-slate-400">
                    <div className="flex justify-between">
                      <span>Credit limit</span>
                      <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {fmt(creditProfile.creditLimit)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>Available</span>
                      <span
                        className={`font-mono tabular-nums ${
                          (creditProfile.availableCredit ?? 0) <= 0
                            ? 'font-semibold text-rose-600 dark:text-rose-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {creditProfile.availableCredit != null ? fmt(creditProfile.availableCredit) : '—'}
                      </span>
                    </div>
                  </div>
                )}
                {creditLoading && (
                  <div className="mt-1.5 text-2xs text-slate-500 dark:text-slate-400">Checking credit…</div>
                )}
              </div>
            )}
            {customers.length === 0 && !loading && (
              <div className="space-y-1.5">
                <p className="text-caption text-slate-500 dark:text-slate-400">Add a customer first.</p>
                <Button variant="secondary" size="sm" onClick={() => setIsNewCustomerOpen(true)}>
                  New customer
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>{isQuoteMode ? 'Quotation details' : 'Invoice details'}</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <div>
              <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="inv-number">
                {isQuoteMode
                  ? 'Quotation number'
                  : isEstimate
                  ? 'Quote / Estimate number'
                  : isReceiptDefault
                  ? 'Sales receipt number'
                  : 'Invoice number'}
              </label>
              <input
                id="inv-number"
                value={invoiceNumber}
                readOnly
                placeholder="Auto-generated"
                className="app-input font-mono font-semibold text-brand-700 dark:text-brand-300 bg-slate-50 dark:bg-slate-800/60 cursor-default"
              />
              <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                Auto-generated number:{' '}
                <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                  {invoiceNumber || 'Fetching…'}
                </span>
              </p>
            </div>
            <div>
              <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="inv-date">
                {isQuoteMode ? 'Quotation date' : 'Invoice date'} <span className="text-rose-600 dark:text-rose-400">*</span>
              </label>
              <input
                id="inv-date"
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
                className="app-input font-mono"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="inv-terms">
                  Terms
                </label>
                <select id="inv-terms" value={terms} onChange={e => setTerms(e.target.value)} className="app-input">
                  {termOptions.map(t => (
                    <option key={t.label} value={t.label}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="inv-due">
                  {isQuoteMode ? 'Valid until' : 'Due date'}
                </label>
                <input
                  id="inv-due"
                  type="date"
                  value={dueDate}
                  onChange={e => setDueDate(e.target.value)}
                  className="app-input font-mono"
                />
              </div>
            </div>
            {isForeign && (
              <div>
                <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="inv-currency">
                  Currency
                </label>
                <div className="app-input flex items-center justify-between font-mono">
                  <span>{currency}</span>
                  <span className={`text-2xs ${currencyReady ? 'text-slate-500 dark:text-slate-400' : 'text-rose-600 dark:text-rose-400'}`}>
                    {currencyReady ? `1 ${currency} = ${fxRate} ${baseCurrency}` : 'No rate'}
                  </span>
                </div>
                {!currencyReady && (
                  <p className="mt-1 text-2xs text-rose-600 dark:text-rose-400">
                    No exchange rate for {currency}. Add one in FX settings before saving.
                  </p>
                )}
              </div>
            )}
            {!isEstimate && !isQuoteMode && (
              <div>
                <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="inv-payment-method">
                  Payment Method {isReceiptDefault && <span className="text-rose-600 dark:text-rose-400">*</span>}
                </label>
                <FinancialAccountSelector
                  id="inv-payment-method"
                  ariaLabel="Payment Method"
                  value={bankAccountId}
                  onChange={setBankAccountId}
                  accounts={financialAccounts}
                  loading={financialAccountsLoading}
                  error={financialAccountsError}
                  onRetry={reloadFinancialAccounts}
                  includeUndeposited
                  filterCurrencyCode={currency}
                  required={isReceiptDefault}
                  placeholder={isReceiptDefault ? 'Select payment method…' : 'Select for Save & Pay…'}
                />
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Notes</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={2}
              placeholder="Add a note for the customer…"
              className="app-input !h-auto resize-none py-2"
            />
          </div>
        </aside>

        {/* Line items */}
        <section className="min-w-0 space-y-2.5 p-4 min-[600px]:px-6 min-[600px]:py-4 min-[900px]:min-h-0 min-[900px]:flex-1 min-[900px]:overflow-y-auto">
          {!isQuoteMode && !isEstimate && referralEligibility?.featureEnabled && referralEligibility?.eligible && !applyReferralDiscount && !referralPromptDismissed && (
            <div
              role="region"
              aria-label="Referrer discount offer"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50/80 px-3.5 py-2.5 text-caption dark:border-emerald-500/30 dark:bg-emerald-500/10"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
                  <Gift className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="font-semibold text-emerald-950 dark:text-emerald-200">
                    Referrer discount available ({referralEligibility.refereeDiscountPercent}%)
                  </div>
                  <p className="text-2xs text-emerald-800 dark:text-emerald-300">
                    {referralEligibility.referrerName
                      ? `${selectedCustomer?.companyName || 'This new customer'} was referred by ${referralEligibility.referrerName}. `
                      : `${selectedCustomer?.companyName || 'This new customer'} qualifies for a first-invoice referral discount. `}
                    Apply {referralEligibility.refereeDiscountPercent}% discount and credit referrer reward once settled?
                    {referralEligibility.minQualifyingSpend > 0 && subtotal > 0 && subtotal < referralEligibility.minQualifyingSpend
                      ? ` (Min qualifying spend: ${fmt(referralEligibility.minQualifyingSpend)})`
                      : ''}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setDiscountMode('%');
                    setDiscountValue(String(referralEligibility.refereeDiscountPercent));
                    setApplyReferralDiscount(true);
                  }}
                >
                  Apply {referralEligibility.refereeDiscountPercent}% Discount
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setReferralPromptDismissed(true)}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          )}
          {!isQuoteMode && !isEstimate && applyReferralDiscount && referralEligibility && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-200 bg-brand-50/70 px-3 py-2 text-caption dark:border-brand-500/30 dark:bg-brand-500/10">
              <div className="flex items-center gap-2 text-brand-900 dark:text-brand-200">
                <Gift className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                <span>
                  <strong>{referralEligibility.refereeDiscountPercent}% referral discount active</strong>
                  {referralEligibility.referrerName ? ` · Referrer: ${referralEligibility.referrerName}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setApplyReferralDiscount(false);
                  setDiscountValue('');
                  setReferralPromptDismissed(true);
                }}
                className="text-2xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              >
                Remove
              </button>
            </div>
          )}
          <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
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
              <Sparkles className="h-3.5 w-3.5 text-amber-700" /> AI Invoice
            </button>
          </div>

          {mode === 'ai' && (
            <div className="rounded-lg border border-amber-300/70 bg-amber-50/70 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
              <div className="flex flex-col min-[480px]:flex-row gap-2">
                <input
                  value={aiRequest}
                  aria-label="Describe the invoice"
                  onChange={e => setAiRequest(e.target.value)}
                  placeholder="Describe the invoice (e.g. 500 A4 flyers + 2 reams A4 80gsm)"
                  className="app-input flex-1"
                />
                <Button variant="primary" size="sm" onClick={aiDraft} disabled={aiBusy} className="shrink-0">
                  {aiBusy ? 'Working…' : 'AI draft'}
                </Button>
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
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => (validLineCount > 0 ? setAiApplyConfirm(true) : applyAiDraft('replace'))}
                      disabled={aiBusy}
                    >
                      Apply draft to form
                    </Button>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-2xs text-slate-600 dark:text-slate-300">Existing lines present —</span>
                      <Button variant="danger" size="sm" onClick={() => applyAiDraft('replace')}>Replace</Button>
                      <Button variant="primary" size="sm" onClick={() => applyAiDraft('append')}>Append</Button>
                      <Button variant="secondary" size="sm" onClick={() => setAiApplyConfirm(false)}>Cancel</Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="relative z-20 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SearchDropdown label="Item" placeholder="Search inventory…" items={itemCatalog} onPick={handlePickItem} formatMoney={fmt} />
            <SearchDropdown label="Services" placeholder="Search services…" items={serviceCatalog} onPick={handlePickItem} formatMoney={fmt} />
          </div>

          <div className="flex items-center gap-2.5 text-caption text-slate-500 dark:text-slate-400">
            <span>Units left: <span className="font-mono font-medium text-slate-700 dark:text-slate-200">{unitsLeft == null ? '—' : unitsLeft}</span></span>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span className="text-brand-600 dark:text-brand-400">Alt+F2 · Item History</span>
          </div>

          <div className="surface relative z-0 overflow-hidden">
            {isMobileLayout ? (
              <div className="divide-y divide-slate-200/80 dark:divide-white/[0.08]">
                {lines.map((line, idx) => {
                  return (
                    <div key={line.id} className="space-y-2.5 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-2xs font-semibold text-slate-500 dark:bg-white/[0.06] dark:text-slate-300">
                          #{idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeLine(line.id)}
                          aria-label={`Remove line ${idx + 1}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <input
                        value={line.description}
                        aria-label={`Description for line ${idx + 1}`}
                        onChange={e => updateLine(line.id, { description: e.target.value })}
                        placeholder="Description"
                        readOnly={!!line.quickPrint}
                        className="app-input"
                      />
                      <div className="grid grid-cols-3 gap-2 items-end">
                        <div>
                          <label className="mb-1 block text-2xs font-medium text-slate-500 dark:text-slate-400">Qty</label>
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            aria-label={`Quantity for line ${idx + 1}`}
                            value={lineNumberDrafts[line.id]?.quantity ?? String(line.quantity)}
                            readOnly={!!line.quickPrint}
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
                          <label className="mb-1 block text-2xs font-medium text-slate-500 dark:text-slate-400">Price</label>
                          <input
                            type="text"
                            inputMode="decimal"
                            pattern="[0-9]*[.]?[0-9]*"
                            aria-label={`Price for line ${idx + 1}`}
                            value={lineNumberDrafts[line.id]?.rate ?? String(line.rate)}
                            readOnly={!!line.quickPrint}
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
                          {!line.priceOverride && line.appliedRuleName && (
                            <div className="mt-0.5 text-right text-[10px] text-emerald-700 dark:text-emerald-400 truncate" title={line.appliedRuleName}>
                              {line.appliedRuleName}
                              {line.appliedDiscountPct ? ` (-${line.appliedDiscountPct}%)` : ''}
                            </div>
                          )}
                        </div>
                        <div className="text-right pb-2">
                          <div className="text-2xs text-slate-500 dark:text-slate-400">Amount</div>
                          <div className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-white">
                            {fmt(line.quantity * line.rate)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
            <div className="overflow-x-auto">
            <table className="data-table data-table-compact min-w-[620px]">
              <thead>
                <tr>
                  <th className="w-11 text-center">SN</th>
                  <th>Description</th>
                  <th className="w-24 text-right numeric-cell">Qty</th>
                  <th className="w-28 text-right numeric-cell">Price</th>
                  <th className="w-32 text-right numeric-cell">Amount</th>
                  <th className="w-12" />
                </tr>
              </thead>
              <tbody>
                {lines.map((line, idx) => (
                  <tr key={line.id}>
                    <td className="w-11 text-center font-mono tabular-nums text-slate-500">{idx + 1}</td>
                    <td>
                      <input
                        value={line.description}
                        aria-label={`Description for line ${idx + 1}`}
                        onChange={e => updateLine(line.id, { description: e.target.value })}
                        placeholder="Description"
                        readOnly={!!line.quickPrint}
                        className="w-full rounded border-0 bg-transparent px-1.5 py-1 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                      />
                    </td>
                    <td className="w-24 text-right numeric-cell">
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        aria-label={`Quantity for line ${idx + 1}`}
                        value={lineNumberDrafts[line.id]?.quantity ?? String(line.quantity)}
                        readOnly={!!line.quickPrint}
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
                        readOnly={!!line.quickPrint}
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
                      {!line.priceOverride && line.appliedRuleName && (
                        <div className="text-right text-[10px] text-emerald-700 dark:text-emerald-400 truncate" title={line.appliedRuleName}>
                          {line.appliedRuleName}
                          {line.appliedDiscountPct ? ` (-${line.appliedDiscountPct}%)` : ''}
                        </div>
                      )}
                    </td>
                    <td className="w-32 text-right numeric-cell font-mono font-medium tabular-nums whitespace-nowrap text-slate-900 dark:text-white">
                      {fmt(line.quantity * line.rate)}
                    </td>
                    <td className="text-center">
                      <button
                        type="button"
                        onClick={() => removeLine(line.id)}
                        aria-label={`Remove line ${idx + 1}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            )}
            {validLineCount === 0 && (
              <div className="border-t border-slate-200/80 px-3 py-2 text-center text-caption text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
                Search for an item above, or type a description to add the first line
              </div>
            )}
          </div>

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

          <div className="grid grid-cols-1 items-start gap-5 min-[768px]:grid-cols-[1fr_320px]">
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
                <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="flex items-center gap-2.5">
                    <label htmlFor="inv-other" className="w-16 text-caption text-slate-500 dark:text-slate-400">Amount</label>
                    <input
                      id="inv-other"
                      type="number"
                      min={0}
                      value={otherCharges}
                      onChange={e => setOtherCharges(e.target.value)}
                      placeholder="0.00"
                      className="app-input !w-28 text-right font-mono tabular-nums"
                    />
                    <span className="text-2xs text-slate-500 dark:text-slate-400">Base extra charge (delivery, handling, etc.)</span>
                  </div>

                  {/* Itemized charges & adjustments */}
                  <div className="space-y-1.5 border-t border-slate-200/80 pt-2.5 dark:border-white/[0.06]">
                    <div className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Itemized Charges &amp; Adjustments
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {CHARGE_PRESETS.map(preset => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            setAdjLabel(preset);
                            setAdjKind('charge');
                          }}
                          className="rounded border border-slate-200 bg-white px-2 py-0.5 text-2xs text-slate-600 hover:border-brand-400 hover:text-brand-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300"
                        >
                          + {preset}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Adjustment type"
                        value={adjKind}
                        onChange={e => setAdjKind(e.target.value as ChargeAdjustmentItem['kind'])}
                        className="app-input !w-36 text-xs"
                      >
                        <option value="charge">Extra Charge (+)</option>
                        <option value="adjustment_add">Surcharge (+)</option>
                        <option value="adjustment_credit">Adjustment Credit (−)</option>
                      </select>
                      <input
                        type="text"
                        aria-label="Adjustment description"
                        value={adjLabel}
                        onChange={e => setAdjLabel(e.target.value)}
                        placeholder="e.g. Rush fee, rounding credit"
                        className="app-input min-w-[140px] flex-1 text-xs"
                      />
                      <input
                        type="number"
                        min={0}
                        step="any"
                        aria-label="Adjustment amount"
                        value={adjAmount}
                        onChange={e => setAdjAmount(e.target.value)}
                        placeholder="0.00"
                        className="app-input !w-24 text-right font-mono tabular-nums"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Plus className="h-3.5 w-3.5" />}
                        onClick={() => addAdjustmentItem()}
                        disabled={!adjLabel.trim() || !(Number(adjAmount) > 0)}
                      >
                        Add
                      </Button>
                    </div>
                    {adjustments.length > 0 && (
                      <div className="space-y-1 pt-1">
                        {adjustments.map(item => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2 rounded bg-white px-2.5 py-1 text-2xs ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-white/10"
                          >
                            <span className="text-slate-700 dark:text-slate-200">
                              {item.label}{' '}
                              <span className="text-slate-400">
                                ({item.kind === 'adjustment_credit' ? 'Credit' : item.kind === 'adjustment_add' ? 'Surcharge' : 'Charge'})
                              </span>
                            </span>
                            <span className="flex items-center gap-2">
                              <span className={`font-mono font-semibold tabular-nums ${item.kind === 'adjustment_credit' ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-200'}`}>
                                {item.kind === 'adjustment_credit' ? '-' : '+'}{fmt(item.amount)}
                              </span>
                              <button
                                type="button"
                                aria-label={`Remove ${item.label}`}
                                onClick={() => setAdjustments(prev => prev.filter(x => x.id !== item.id))}
                                className="text-slate-400 hover:text-rose-600"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Coupon / Promotion Code */}
                  <div className="space-y-1.5 border-t border-slate-200/80 pt-2.5 dark:border-white/[0.06]">
                    <div className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <Tag className="h-3 w-3" />
                      Coupon / Promotion Code
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        aria-label="Coupon code"
                        value={couponInput}
                        onChange={e => {
                          setCouponInput(e.target.value.toUpperCase());
                          setCouponError(null);
                        }}
                        placeholder="Enter promo code"
                        className="app-input min-w-[140px] flex-1 font-mono text-xs uppercase"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => applyCouponByCode(couponInput)}
                        disabled={!couponInput.trim()}
                      >
                        Apply Coupon
                      </Button>
                    </div>
                    {promotions.length > 0 && !appliedCoupon && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {promotions.slice(0, 6).map(p => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => applyCouponByCode(p.code)}
                            className="rounded border border-brand-200 bg-brand-50/70 px-2 py-0.5 text-2xs font-medium text-brand-700 hover:bg-brand-100 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-300"
                          >
                            {p.code} · {p.discountType === 'percent' ? `${p.discountValue}% off` : `${fmt(p.discountValue)} off`}
                          </button>
                        ))}
                      </div>
                    )}
                    {couponError && (
                      <p className="text-2xs font-medium text-rose-600 dark:text-rose-400">{couponError}</p>
                    )}
                    {appliedCoupon && (
                      <div className="flex items-center justify-between gap-2 rounded bg-emerald-50 px-2.5 py-1 text-2xs text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:ring-emerald-800/40">
                        <span>
                          Applied <strong>{appliedCoupon.code}</strong> ({appliedCoupon.name}): −{fmt(appliedCoupon.discountAmount)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setAppliedCoupon(null);
                            setCouponInput('');
                          }}
                          className="font-semibold text-emerald-700 hover:text-rose-600 dark:text-emerald-300"
                        >
                          Remove
                        </button>
                      </div>
                    )}
                    {referralEligibility?.eligible && !applyReferralDiscount && (
                      <button
                        type="button"
                        onClick={() => {
                          setDiscountMode('%');
                          setDiscountValue(String(referralEligibility.refereeDiscountPercent));
                          setApplyReferralDiscount(true);
                        }}
                        className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
                      >
                        <Gift className="h-3 w-3" />
                        Apply customer referral discount ({referralEligibility.refereeDiscountPercent}%)
                      </button>
                    )}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="w-16 text-caption text-slate-500 dark:text-slate-400">Discount</span>
                <div className="seg" role="group" aria-label="Discount type">
                  {(['K', '%'] as const).map(m => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={discountMode === m}
                      onClick={() => {
                        setDiscountMode(m);
                        if (m !== '%' || Number(discountValue) !== referralEligibility?.refereeDiscountPercent) {
                          setApplyReferralDiscount(false);
                        }
                      }}
                      className={discountMode === m ? 'on' : ''}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <input
                  id="inv-discount"
                  type="number"
                  min={0}
                  max={discountMode === '%' ? 100 : undefined}
                  step="any"
                  aria-label="Discount value"
                  value={discountValue}
                  onChange={e => {
                    const nextVal = e.target.value;
                    setDiscountValue(nextVal);
                    if (
                      discountMode !== '%' ||
                      Number(nextVal) !== referralEligibility?.refereeDiscountPercent
                    ) {
                      setApplyReferralDiscount(false);
                    }
                  }}
                  placeholder={discountMode === '%' ? '0%' : '0.00'}
                  className="app-input !w-28 text-right font-mono tabular-nums"
                />
                {discountAmount > 0 && (
                  <span className="font-mono text-2xs font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    -{fmt(discountAmount)}
                  </span>
                )}
              </div>
              {discountExceedsSubtotal && (
                <p className="text-2xs font-medium text-rose-600 dark:text-rose-400">
                  Discount cannot exceed subtotal ({fmt(subtotal)}).
                </p>
              )}
              <div className="flex items-center gap-2.5">
                <label htmlFor="inv-tax" className="w-16 text-caption text-slate-500 dark:text-slate-400">Tax %</label>
                <input
                  id="inv-tax"
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={isExempt ? 0 : taxPercent}
                  disabled
                  readOnly
                  className="app-input !w-28 text-right font-mono tabular-nums"
                />
                <span className="text-2xs text-slate-500 dark:text-slate-400">
                  {isExempt ? 'Tax exempt' : 'Company tax policy'}
                </span>
              </div>

              {overLimit && (
                <InlineAlert tone="error">
                  <strong className="font-semibold">Credit limit exceeded.</strong>{' '}
                  This invoice exceeds the customer&apos;s available credit
                  {creditProfile?.availableCredit != null ? ` of ${fmt(creditProfile.availableCredit)}` : ''}. An override reason is required and the server will verify permission.
                  <div className="mt-2">
                    <label htmlFor="inv-override" className="mb-1 block text-2xs font-medium">Override reason</label>
                    <textarea
                      id="inv-override"
                      value={overrideReason}
                      onChange={e => setOverrideReason(e.target.value)}
                      rows={2}
                      placeholder="Why is this over the limit?"
                      className="app-input py-1.5"
                    />
                  </div>
                </InlineAlert>
              )}
            </div>

            <div className="modal-paper space-y-1.5 p-3 text-caption">
              <div className="modal-section-title">
                <span>Price &amp; margin preview</span>
              </div>
              {!isForeign && (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Cost of Sales</span>
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                      {costKnown ? fmt(cost) : 'Unavailable'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">
                      Gross Profit{costKnown && grossMarginPct != null ? ` (${Math.round(grossMarginPct) || 0}%)` : ''}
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
                </>
              )}
              {isForeign && (
                <p className="text-2xs text-slate-500 dark:text-slate-400">
                  Server computes cost and margin for {currency} invoices.
                </p>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Subtotal</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  {fmt(subtotal)}
                </span>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    Discount{discountMode === '%' && effectiveDiscountPercent > 0 ? ` (${effectiveDiscountPercent}%)` : ''}
                  </span>
                  <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    -{fmt(discountAmount)}
                  </span>
                </div>
              )}
              {creditAdjustmentsTotal > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Adjustment Credits</span>
                  <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    -{fmt(creditAdjustmentsTotal)}
                  </span>
                </div>
              )}
              {appliedCoupon && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Coupon ({appliedCoupon.code})</span>
                  <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    -{fmt(appliedCoupon.discountAmount)}
                  </span>
                </div>
              )}
              {otherChargesValue > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Other Charges</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {fmt(otherChargesValue)}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">
                  Sales Tax ({isExempt ? 0 : taxPercent}%)
                </span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  {fmt(taxAmount)}
                </span>
              </div>
              <div className="flex justify-between gap-2 border-t border-slate-200 pt-1.5 font-semibold dark:border-white/[0.08]">
                <span className="text-slate-600 dark:text-slate-300">Total Due</span>
                <span className="font-mono text-[15px] tabular-nums text-brand-600 dark:text-brand-400">
                  {fmt(total)}
                </span>
              </div>
              {isQuoteMode && canReadTransportReserve && reserveConfig.loaded && (
                <div
                  data-testid="quote-modal-transport-reserve-estimate"
                  className="mt-2 rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-2.5 py-2 dark:border-indigo-500/25 dark:bg-indigo-500/10"
                >
                  <div className="flex items-center justify-between gap-2 text-2xs font-semibold text-indigo-900 dark:text-indigo-200">
                    <span>Logistics ({reserveConfig.reservePercentage}%)</span>
                    <span className="font-mono tabular-nums">
                      {formatCurrency(estimatedTransportReserve, baseCurrency || currency)}
                    </span>
                  </div>
                </div>
              )}
              <p className="flex items-start gap-1.5 pt-1 text-2xs text-slate-500 dark:text-slate-400">
                <FileText className="mt-0.5 h-3 w-3 shrink-0" />
                {isQuoteMode
                  ? 'Saved as a draft Quotation. No ledger or inventory posting occurs until accepted and invoiced.'
                  : 'Posted directly to Accounts Receivable, Inventory & General Ledger on save.'}
              </p>
            </div>
          </div>
        </section>
      </div>

      {approvalNotice && (
        <div role="status" className="border-t border-amber-200 bg-amber-50 px-5 py-2 text-caption text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
          {approvalNotice}
        </div>
      )}

      {error && (
        <div role="alert" aria-live="assertive" className="border-t border-rose-200 bg-rose-50 px-5 py-2 text-caption text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-2.5 dark:border-white/10">
        <span className="modal-status">
          {loading
            ? 'Loading customers & items…'
            : `${fmt(total)} · ${selectedCustomer?.companyName || companyProfile?.name || 'No customer selected'}`}
        </span>
        <div className="flex w-full min-[600px]:w-auto flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={beforeClose}
            className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial"
          >
            Cancel
          </button>
          {!isEstimate && !isQuoteMode && !isReceiptDefault && (
            <button
              type="button"
              onClick={() => handleSave(true)}
              disabled={saveDisabled || !bankAccountId}
              className="btn btn-secondary flex-1 min-[600px]:flex-initial"
            >
              Save &amp; Pay
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              isQuoteMode
                ? submitQuote()
                : isEstimate
                ? submitEstimate()
                : handleSave(isReceiptDefault)
            }
            disabled={saveDisabled || (isReceiptDefault && !bankAccountId)}
            className="btn modal-btn-primary w-full min-[480px]:w-auto"
          >
            {isQuoteMode ? 'Save Quotation' : isEstimate ? 'Save Estimate' : isReceiptDefault ? 'Save Receipt' : 'Save & Finalise'}
          </button>
        </div>
      </footer>
    </ModalShell>

    {variantPickerItem && (
      <ModalShell
        open
        onClose={() => setVariantPickerItem(null)}
        size="sm"
        titleId="invoice-variant-picker-title"
        overlayZIndex={60}
        centered
        backdrop="dim"
      >
        <ModalHeader
          titleId="invoice-variant-picker-title"
          title={`Choose variant — ${variantPickerItem.name}`}
          subtitle="Select a variant to add it to the invoice"
          icon={<FileText className="h-4 w-4" />}
          tone="brand"
          onClose={() => setVariantPickerItem(null)}
        />
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
          {(variantPickerItem.variants || []).map(v => (
            <button
              key={v.id}
              type="button"
              onClick={() => {
                addItem(variantPickerItem, v);
                setVariantPickerItem(null);
              }}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-3 text-left transition-colors hover:border-brand-500 hover:bg-brand-50/60 focus-visible:outline-2 focus-visible:outline-brand-600 dark:border-white/10 dark:hover:border-brand-400 dark:hover:bg-brand-500/10"
              aria-label={`Add variant ${v.variantName} to invoice`}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-slate-900 dark:text-white">
                  {v.variantName}
                </span>
                <span className="block truncate font-mono text-2xs text-slate-500 dark:text-slate-400">
                  {v.sku}
                  {v.onHand ? ` · ${v.onHand} in stock` : ''}
                </span>
              </span>
              <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-brand-700 dark:text-brand-300">
                {fmt(v.salesPrice > 0 ? v.salesPrice : variantPickerItem.price)}
              </span>
            </button>
          ))}
        </div>
        <footer className="modal-foot">
          <span className="modal-status">Choose a variant to continue</span>
          <button
            type="button"
            onClick={() => setVariantPickerItem(null)}
            className="btn btn-secondary modal-btn-secondary"
          >
            Cancel
          </button>
        </footer>
      </ModalShell>
    )}

    <QuickPrintJobModal
      open={open && quickPrintOpen}
      onClose={() => setQuickPrintOpen(false)}
      onAdd={addQuickPrintJob}
      targetLabel="this invoice"
    />
    </>
  );
};
