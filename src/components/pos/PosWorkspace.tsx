import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Banknote,
  BarChart3,
  BookOpen,
  ChevronDown,
  CreditCard,
  Home,
  Layers,
  Menu,
  Minus,
  Package,
  PencilLine,
  Plus,
  PlusSquare,
  Printer,
  ReceiptText,
  Search,
  Settings,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  smartOpsApi,
  type ApiPosCatalog,
  type ApiPosShift,
} from '../../services/smartOpsApi';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { printingApi } from '../../services/printingApi';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import { shouldShowItemPictures } from '../../shared/itemPicture';
import { ItemThumbnail } from '../inventory/ItemPictureField';
import { QuickPrintJobModal, type QuickPrintJobDraft } from '../modals/QuickPrintJobModal';
import { OnlineStatusBanner } from './OnlineStatusBanner';
import { ShiftManager } from './ShiftManager';
import { PosPaymentModal } from './PosPaymentModal';
import { PosPaymentSuccessModal } from './PosPaymentSuccessModal';
import { PosReportsPanel } from './PosReportsPanel';
import {
  PosCustomersView,
  PosInventoryView,
  PosOrdersView,
  PosSettingsView,
} from './PosSubViews';
import {
  formatPosDateLabel,
  formatPosTimeLabel,
  type CartLine,
  type PosNavSection,
  type PosPreviewTotals,
  type SplitTenderRow,
  type TenderMode,
} from './posTypes';
import {
  deliverViaWhatsApp,
  openWhatsAppConversation,
  resolveCountryContextFromProfile,
} from '../../services/whatsappDelivery';
import { normalizePhoneToInternational } from '../../shared/whatsapp';

type CatalogItem = ApiPosCatalog['items'][number];
type RecentOrder = ApiPosCatalog['recentOrders'][number];

const ProductTypeTile: React.FC<{ itemType: string }> = ({ itemType }) => {
  if (itemType === 'printing_service') {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
        <Printer className="h-5 w-5" aria-hidden="true" />
      </div>
    );
  }
  if (itemType === 'stationery') {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gold-100/80 text-gold-600 dark:bg-gold-500/15 dark:text-gold-300">
        <PencilLine className="h-5 w-5" aria-hidden="true" />
      </div>
    );
  }
  if (itemType === 'printed_product') {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
        <BookOpen className="h-5 w-5" aria-hidden="true" />
      </div>
    );
  }
  return (
    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-paper-inset text-ink-2">
      <Layers className="h-5 w-5" aria-hidden="true" />
    </div>
  );
};

export const PosWorkspace: React.FC = () => {
  const {
    setIsPosModalOpen,
    companyProfile,
    triggerShortcutNotice,
    openDocumentPreview,
  } = useAccounting();
  const { user: authUser, activeCompany } = useAuth();

  const currency = companyProfile.currency || 'K';
  const companyName = companyProfile.name || 'Prime Printing';
  const countryContext = useMemo(
    () => resolveCountryContextFromProfile(companyProfile),
    [companyProfile]
  );

  // Live clock
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const dateLabel = formatPosDateLabel(now);
  const timeLabel = formatPosTimeLabel(now);

  // Navigation & UI chrome
  const [activeNav, setActiveNav] = useState<PosNavSection>('sales');
  const [stage, setStage] = useState<'browse' | 'payment' | 'complete'>('browse');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [shiftModalOpen, setShiftModalOpen] = useState(false);

  // Data state
  const [catalog, setCatalog] = useState<ApiPosCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentShift, setCurrentShift] = useState<ApiPosShift | null>(null);

  // Catalog filters & overlays
  const [categoryTab, setCategoryTab] = useState<'all' | 'printing_service' | 'printed_product' | 'stationery'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [variantPickerItem, setVariantPickerItem] = useState<CatalogItem | null>(null);
  const [showQuickPrint, setShowQuickPrint] = useState(false);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customDesc, setCustomDesc] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [customQty, setCustomQty] = useState('1');

  // Cart & checkout state
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [walkInName, setWalkInName] = useState('Walk-In Cash Customer');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromoCode, setAppliedPromoCode] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [taxRate, setTaxRate] = useState('16');
  const [isTaxExempt, setIsTaxExempt] = useState(false);
  const [preview, setPreview] = useState<PosPreviewTotals | null>(null);

  // Payment state
  const [tenderMode, setTenderMode] = useState<TenderMode>('cash');
  const [depositAccountId, setDepositAccountId] = useState('');
  const [amountTendered, setAmountTendered] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [splitTenders, setSplitTenders] = useState<SplitTenderRow[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [completedOrder, setCompletedOrder] = useState<RecentOrder | null>(null);
  const [whatsappBusy, setWhatsappBusy] = useState(false);
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [confirmVoidOrder, setConfirmVoidOrder] = useState<RecentOrder | null>(null);

  const showPictures = shouldShowItemPictures(catalog?.posSettings ?? null, 'pos');

  const loadShift = useCallback(async () => {
    try {
      const res = await smartOpsApi.getCurrentPosShift();
      setCurrentShift(res.shift ?? null);
    } catch {
      /* shift status optional */
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await smartOpsApi.getPosCatalog();
      setCatalog(data);
      if (data.company?.defaultTaxRate != null) {
        setTaxRate(String(data.company.defaultTaxRate));
      }
      if (!depositAccountId && data.depositAccounts?.length) {
        setDepositAccountId(String(data.depositAccounts[0].id));
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load POS catalog');
    } finally {
      setLoading(false);
    }
  }, [depositAccountId]);

  useEffect(() => {
    void loadCatalog();
    void loadShift();
  }, [loadCatalog, loadShift]);

  useEffect(() => {
    const onUpdated = () => {
      void loadShift();
    };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [loadShift]);

  // Escape closes inline overlays only (never wipes active sale)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (variantPickerItem) setVariantPickerItem(null);
      else if (showCustomForm) setShowCustomForm(false);
      else if (shiftModalOpen) setShiftModalOpen(false);
      else if (confirmVoidOrder) setConfirmVoidOrder(null);
      else if (profileMenuOpen) setProfileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [variantPickerItem, showCustomForm, shiftModalOpen, confirmVoidOrder, profileMenuOpen]);

  // Local fallback totals so UI is instant even before server preview resolves
  const localTotals: PosPreviewTotals = useMemo(() => {
    const gross = Number(
      cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0).toFixed(2)
    );
    const rate = isTaxExempt ? 0 : Math.max(0, Number(taxRate) || 0);
    const taxableGross = cart
      .filter(l => l.isTaxable)
      .reduce((s, l) => s + l.quantity * l.unitPrice, 0);
    const taxAmount = Number(((taxableGross * rate) / 100).toFixed(2));
    return {
      grossSubtotal: gross,
      promoId: null,
      promoCode: null,
      promoDiscount: 0,
      referralDiscount: 0,
      totalDiscount: 0,
      netSubtotal: gross,
      taxRate: rate,
      taxAmount,
      total: Number((gross + taxAmount).toFixed(2)),
      warnings: [],
      referralInfo: null,
    };
  }, [cart, isTaxExempt, taxRate]);

  // Debounced server-authoritative pricing preview
  const refreshPreview = useCallback(
    async (overridePromo?: string, overrideReferral?: string) => {
      if (cart.length === 0) {
        setPreview(null);
        return;
      }
      try {
        const res = await smartOpsApi.previewPos({
          customerId: customerId ? Number(customerId) : undefined,
          lines: cart.map(l => ({
            itemId: l.itemId,
            variantId: l.variantId,
            description: l.description,
            quantity: l.quantity,
            rate: l.unitPrice,
            manualOverride: Boolean(l.manualOverride),
            taxable: l.isTaxable,
          })),
          promoCode: (overridePromo ?? appliedPromoCode).trim() || undefined,
          referralCode: (overrideReferral ?? referralCode).trim() || undefined,
          taxRate: Number(taxRate) || 0,
          isTaxExempt,
        });
        setPreview({
          grossSubtotal: res.grossSubtotal,
          promoId: res.promoApplied?.id ?? null,
          promoCode: res.promoApplied?.code ?? null,
          promoDiscount: res.promoDiscount,
          referralDiscount: res.referralDiscount,
          totalDiscount: res.totalDiscount,
          netSubtotal: res.netSubtotal,
          taxRate: isTaxExempt ? 0 : Number(taxRate) || 0,
          taxAmount: res.taxAmount,
          total: res.total,
          warnings: [],
          referralInfo: res.referralApplied
            ? { referrerName: res.referralApplied.referrerName, code: res.referralApplied.code }
            : null,
        });
      } catch {
        /* retain localTotals fallback cleanly */
      }
    },
    [cart, customerId, appliedPromoCode, referralCode, taxRate, isTaxExempt]
  );

  useEffect(() => {
    if (cart.length === 0) {
      setPreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshPreview();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [cart, customerId, appliedPromoCode, referralCode, taxRate, isTaxExempt, refreshPreview]);

  const totals = preview ?? localTotals;
  const cartItemCount = useMemo(
    () => cart.reduce((sum, line) => sum + line.quantity, 0),
    [cart]
  );

  const selectedCustomer = useMemo(
    () => catalog?.customers.find(c => String(c.id) === customerId) ?? null,
    [catalog?.customers, customerId]
  );

  const categoryCounts = useMemo(() => {
    const items = catalog?.items ?? [];
    return {
      all: items.length,
      printing_service: items.filter(i => i.itemType === 'printing_service').length,
      printed_product: items.filter(i => i.itemType === 'printed_product').length,
      stationery: items.filter(i => i.itemType === 'stationery').length,
    };
  }, [catalog?.items]);

  const cartQtyByItemId = useMemo(() => {
    const map = new Map<number, number>();
    for (const line of cart) {
      if (line.itemId != null) {
        map.set(line.itemId, (map.get(line.itemId) || 0) + line.quantity);
      }
    }
    return map;
  }, [cart]);

  const filteredItems = useMemo(() => {
    const list = catalog?.items ?? [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter(item => {
      if (categoryTab !== 'all' && item.itemType !== categoryTab) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        (item.barcode || '').toLowerCase().includes(q)
      );
    });
  }, [catalog?.items, categoryTab, searchQuery]);

  // Cart manipulation
  const addVariantLine = (
    item: CatalogItem,
    variant?: CatalogItem['variants'][number]
  ) => {
    const key = variant ? `item-${item.id}-v-${variant.id}` : `item-${item.id}`;
    const desc = variant ? `${item.name} (${variant.variantName})` : item.name;
    const price = variant ? variant.salesPrice : item.salesPrice;
    const sku = variant ? variant.sku : item.sku;
    setCart(prev => {
      const existing = prev.find(l => l.key === key);
      if (existing) {
        return prev.map(l => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          key,
          itemId: item.id,
          variantId: variant?.id,
          description: desc,
          sku,
          imageUrl: item.imageUrl ?? null,
          itemType: item.itemType,
          quantity: 1,
          unitPrice: price,
          isTaxable: item.isTaxable,
        },
      ];
    });
  };

  const handleProductClick = (item: CatalogItem) => {
    if (item.availableQty !== null && item.availableQty <= 0) {
      triggerShortcutNotice(`${item.name} is out of stock`, 'warning');
      return;
    }
    if (item.variants && item.variants.length > 0) {
      setVariantPickerItem(item);
      return;
    }
    addVariantLine(item);
    if (activeNav !== 'sales') {
      setActiveNav('sales');
      setStage('browse');
    }
  };

  const handleAddCustomItem = (e: React.FormEvent) => {
    e.preventDefault();
    const price = Number(customPrice);
    const qty = Math.max(1, Number(customQty) || 1);
    if (!customDesc.trim() || !Number.isFinite(price) || price <= 0) {
      triggerShortcutNotice('Enter a valid item description and price', 'warning');
      return;
    }
    setCart(prev => [
      ...prev,
      {
        key: `custom-${Date.now()}`,
        description: customDesc.trim(),
        sku: 'CUSTOM',
        quantity: qty,
        unitPrice: price,
        isTaxable: true,
      },
    ]);
    setCustomDesc('');
    setCustomPrice('');
    setCustomQty('1');
    setShowCustomForm(false);
  };

  const addQuickPrintJob = (draft: QuickPrintJobDraft) => {
    const jobLabel =
      draft.jobType === 'quick_photocopy'
        ? 'Quick Photocopy'
        : draft.jobType === 'type_and_printing'
          ? 'Type & Print'
          : 'General Print';
    setCart(prev => [
      ...prev,
      {
        key: `qp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        description: `${jobLabel} — ${draft.title} (${draft.pages} pp × ${draft.copies} copies)`,
        sku: 'PRINT-JOB',
        quantity: 1,
        unitPrice: draft.estimate.sellingPriceTotal,
        isTaxable: true,
        quickPrint: draft,
      },
    ]);
    triggerShortcutNotice('Quick print job added to sale', 'success');
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart(prev =>
      prev
        .map(line =>
          line.key === key ? { ...line, quantity: Math.max(0, line.quantity + delta) } : line
        )
        .filter(line => line.quantity > 0)
    );
  };

  const removeCartLine = (key: string) => {
    setCart(prev => prev.filter(line => line.key !== key));
  };

  const clearSale = () => {
    setCart([]);
    setPromoCode('');
    setAppliedPromoCode('');
    setReferralCode('');
    setSplitTenders([]);
    setAmountTendered('');
    setReferenceNumber('');
    setPaymentError(null);
    setStage('browse');
  };

  const handleApplyPromo = () => {
    const trimmed = promoCode.trim().toUpperCase();
    setAppliedPromoCode(trimmed);
    void refreshPreview(trimmed, referralCode.trim().toUpperCase());
    if (trimmed) {
      triggerShortcutNotice(`Applying code ${trimmed}...`, 'info');
    }
  };

  // Barcode scan directly from the Sales search input on Enter
  const handleSearchKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const raw = searchQuery.trim();
    if (!raw) return;
    const exactMatch = catalog?.items.find(
      i => (i.barcode && i.barcode === raw) || i.sku.toLowerCase() === raw.toLowerCase()
    );
    if (exactMatch) {
      e.preventDefault();
      handleProductClick(exactMatch);
      setSearchQuery('');
      return;
    }
    try {
      const scanRes = await smartOpsApi.lookupBarcode(raw);
      if (scanRes.found && scanRes.item) {
        const catalogMatch = catalog?.items.find(i => i.id === scanRes.item!.id);
        if (catalogMatch) {
          handleProductClick(catalogMatch);
          setSearchQuery('');
        }
      }
    } catch {
      /* treat as normal text search */
    }
  };

  const openPaymentScreen = (preferredMode?: TenderMode) => {
    if (cart.length === 0) {
      triggerShortcutNotice('Add at least one product before proceeding to payment', 'warning');
      return;
    }
    const mode = preferredMode ?? tenderMode;
    setTenderMode(mode);
    setPaymentError(null);
    if (mode === 'cash' && (!amountTendered || Number(amountTendered) === 0)) {
      setAmountTendered(totals.total.toFixed(2));
    }
    setMobileCartOpen(false);
    setActiveNav('sales');
    setStage('payment');
  };

  const handleCompleteSale = async () => {
    if (cart.length === 0) return;
    const totalDue = totals.total;
    const tenderedNum = Number(amountTendered) || 0;

    if (tenderMode === 'cash' && tenderedNum + 0.001 < totalDue) {
      setPaymentError('Cash tendered is less than the total due.');
      return;
    }
    if (tenderMode === 'split') {
      const sum = splitTenders.reduce((s, t) => s + (Number(t.amount) || 0), 0);
      if (Math.abs(totalDue - sum) > 0.01) {
        setPaymentError('Split tender amounts must equal the exact total due.');
        return;
      }
      if (splitTenders.some(t => (Number(t.amount) || 0) > 0 && !t.depositAccountId)) {
        setPaymentError('Select a deposit account for every split payment row.');
        return;
      }
    }

    setSubmitting(true);
    setPaymentError(null);
    const postedJobs: number[] = [];
    try {
      for (const line of cart) {
        if (!line.quickPrint) continue;
        const draft = line.quickPrint;
        const { job } = await printingApi.postQuickPrintJob({
          jobType: draft.jobType,
          customerId: customerId ? Number(customerId) : null,
          customerName: !customerId ? walkInName.trim() || 'Walk-In Cash Customer' : undefined,
          title: draft.title,
          pages: draft.pages,
          copies: draft.copies,
          printSide: draft.printSide,
          rawPaperItemId: Number(draft.rawPaperItemId),
          rawTonerItemId: Number(draft.rawTonerItemId),
          typingFeeMode: 'per_page',
          typingFeeRate: draft.jobType === 'type_and_printing' ? draft.extraCostPerPage : 0,
          manualSellingPricePerSheet: draft.sellingPricePerSheet,
          jobDate: draft.date,
          notes: draft.notes ?? null,
          idempotencyKey: `pos-quick-${line.key}`,
        });
        const jobId = Number(job?.id);
        if (Number.isInteger(jobId) && jobId > 0) postedJobs.push(jobId);
      }

      const payload: Record<string, unknown> = {
        customerId: customerId ? Number(customerId) : undefined,
        walkInCustomerName: !customerId ? walkInName.trim() || 'Walk-In Cash Customer' : undefined,
        walkInCustomerPhone: !customerId && walkInPhone.trim() ? walkInPhone.trim() : undefined,
        lines: cart.map(l => ({
          itemId: l.itemId,
          variantId: l.variantId,
          description: l.description,
          quantity: l.quantity,
          rate: l.unitPrice,
          manualOverride: Boolean(l.manualOverride),
          taxable: l.isTaxable,
        })),
        promoCode: appliedPromoCode.trim() || promoCode.trim() || undefined,
        referralCode: referralCode.trim() || undefined,
        taxRate: Number(taxRate) || 0,
        isTaxExempt,
        tenderMode,
        depositAccountId:
          tenderMode !== 'split' && tenderMode !== 'on_account' && depositAccountId
            ? Number(depositAccountId)
            : undefined,
        amountTendered: tenderMode === 'cash' ? tenderedNum || totalDue : totalDue,
        referenceNumber: referenceNumber.trim() || undefined,
        tenders:
          tenderMode === 'split'
            ? splitTenders.map(t => ({
                tenderMethod: t.tenderMethod,
                depositAccountId: t.depositAccountId ? Number(t.depositAccountId) : undefined,
                amount: Number(t.amount) || 0,
                referenceNumber: t.referenceNumber.trim() || undefined,
              }))
            : undefined,
        idempotencyKey: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      };

      const order = await smartOpsApi.checkoutPos(payload);
      for (const jobId of postedJobs) {
        try {
          await printingApi.linkJobInvoice(jobId, order.invoiceId);
        } catch {
          /* non-fatal link warning */
        }
      }

      setCompletedOrder(order);
      setWhatsappPhone(order.customerPhone || '');
      setStage('complete');
      triggerShortcutNotice(`Sale ${order.receiptNumber} completed`, 'success');
      void loadCatalog();
      void loadShift();
    } catch (err: any) {
      setPaymentError(err?.message || 'Unable to complete sale');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintOrderReceipt = (order: RecentOrder) => {
    const receiptItems = order.lines?.length
      ? order.lines.map(l => ({ desc: l.desc, qty: l.qty, price: l.price, total: l.total }))
      : [
          {
            desc: `POS Counter Sale (${order.invoiceNumber})`,
            qty: 1,
            price: order.netSubtotal,
            total: order.netSubtotal,
          },
        ];
    const tenderSummary = order.tenders
      .map(t => `${t.tenderMethod} ${formatCurrency(t.amount, currency)}`)
      .join(', ');
    openDocumentPreview({
      kind: 'sales_receipt',
      id: order.invoiceId,
      backendId: order.invoiceId,
      title: 'POS Sales Receipt',
      documentNumber: order.receiptNumber,
      status: order.status,
      documentDate: order.orderDate,
      currencyCode: catalog?.company.baseCurrency || 'MWK',
      company: {
        name: companyProfile.name || catalog?.company.name || 'Prime Printing',
        legalName: companyProfile.legalName,
        ein: companyProfile.ein,
        currency,
        address: companyProfile.address,
        cityStateZip: companyProfile.cityStateZip,
        phone: companyProfile.phone,
        email: companyProfile.email,
      },
      counterparty: {
        roleLabel: 'Customer',
        id: order.customerId,
        name: order.customerName,
        phone: order.customerPhone || undefined,
      },
      lines: receiptItems.map(l => ({
        description: `${l.desc}${tenderSummary ? ` — Tenders: ${tenderSummary}` : ''}`,
        quantity: l.qty,
        rate: l.price,
        amount: l.total,
        taxable: order.taxAmount > 0,
      })),
      totals: {
        subtotal: order.netSubtotal,
        taxRate: order.taxRate,
        taxAmount: order.taxAmount,
        total: order.total,
        amountPaid: order.tenderMode === 'on_account' ? 0 : order.total,
        balanceDue: order.tenderMode === 'on_account' ? order.total : 0,
      },
      journalEntryNumber: order.journalTxnId ? `JE-${order.journalTxnId}` : null,
      notes: order.notes || undefined,
      posMeta: {
        cashierName:
          order.cashierName || authUser?.displayName || authUser?.username || undefined,
        paymentMethod:
          order.tenderMode === 'split'
            ? 'Split Tender'
            : order.tenders[0]?.tenderMethod || order.tenderMode || 'Cash',
        amountTendered: order.amountTendered ?? order.total,
        changeGiven: order.changeDue ?? 0,
        discount: order.totalDiscount ?? 0,
        items: receiptItems,
      },
    });
  };

  const handleSendWhatsApp = async (order: RecentOrder, overridePhone?: string) => {
    const raw = (overridePhone ?? order.customerPhone ?? '').trim();
    const check = normalizePhoneToInternational(raw, countryContext);
    if (!check.ok) {
      triggerShortcutNotice(check.reason, 'error');
      return;
    }
    setWhatsappBusy(true);
    try {
      const message =
        `Thank you ${order.customerName} for shopping at ${companyName}! ` +
        `Receipt ${order.receiptNumber} · Total: ${formatCurrency(order.total, currency)}.`;
      const result = await deliverViaWhatsApp({
        sourceModule: 'pos_receipt',
        documentKind: 'sales_receipt',
        documentId: order.invoiceId,
        documentNumber: order.receiptNumber,
        customerId: order.customerId || null,
        recipientName: order.customerName,
        recipientPhone: check.e164,
        countryContext,
        message,
      });
      if (result.whatsappUrl) {
        openWhatsAppConversation(result.whatsappUrl);
      }
      triggerShortcutNotice('WhatsApp receipt prepared', 'success');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Unable to prepare WhatsApp receipt', 'error');
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleConfirmVoid = async () => {
    if (!confirmVoidOrder) return;
    try {
      await smartOpsApi.voidPosOrder(confirmVoidOrder.id, 'POS register void');
      triggerShortcutNotice(`Order ${confirmVoidOrder.receiptNumber} voided`, 'warning');
      setConfirmVoidOrder(null);
      void loadCatalog();
      void loadShift();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to void order', 'error');
    }
  };

  const startNewSale = () => {
    setCompletedOrder(null);
    clearSale();
    setActiveNav('sales');
    setStage('browse');
  };

  const navItems: Array<{
    id: PosNavSection;
    label: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    { id: 'sales', label: 'Sales', icon: Home },
    { id: 'inventory', label: 'Inventory', icon: Package },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
    { id: 'customers', label: 'Customers', icon: Users },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const shiftOpenedTime = currentShift?.openedAt
    ? new Date(currentShift.openedAt).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  const cashierDisplay = authUser?.displayName || authUser?.username || 'Cashier';
  const cashierRole = activeCompany?.role ? activeCompany.role.replace(/_/g, ' ') : 'Cashier';

  const renderLeftRailContent = () => (
    <div className="flex h-full flex-col justify-between p-3.5 text-[#eef7f6]">
      <div>
        {/* Brand */}
        <div className="mb-5 flex items-center justify-between gap-2 border-b border-white/10 px-1 pb-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gold-300/35 bg-brand-950/70 text-gold-300 shadow-xs">
              <ShoppingCart className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-bold tracking-tight text-white">
                {companyName.split(' ')[0]} POS
              </div>
              <div className="truncate text-[11px] font-medium text-brand-200/75">
                Point of Sale
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-brand-200/80 hover:bg-white/10 hover:text-white lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Nav Items */}
        <nav className="space-y-1" aria-label="POS sections">
          {navItems.map(item => {
            const Icon = item.icon;
            const active =
              activeNav === item.id || (item.id === 'reports' && activeNav === 'orders');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveNav(item.id);
                  if (item.id === 'sales' && stage === 'complete') setStage('browse');
                  else if (item.id === 'sales' && stage === 'payment' && cart.length === 0) setStage('browse');
                  setMobileNavOpen(false);
                }}
                className={`relative flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold whitespace-nowrap transition ${
                  active
                    ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-white shadow-xs'
                    : 'text-[#d3ece9]/85 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-gold-100"
                  />
                )}
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-white' : 'text-brand-300/90'}`} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={() => setIsPosModalOpen(false)}
          className="mt-4 flex w-full items-center gap-2.5 rounded-lg border border-dashed border-white/20 px-3 py-2 text-xs font-semibold whitespace-nowrap text-brand-100/85 transition hover:border-gold-300/50 hover:bg-white/[0.08] hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
          Back to ERP
        </button>
      </div>

      {/* Bottom Shift Card + Profile */}
      <div className="space-y-3 pt-4">
        <div className="rounded-lg border border-white/10 bg-white/[0.06] p-3">
          <div className="flex items-center gap-2.5">
            <Sun
              className={`h-4 w-4 shrink-0 ${
                currentShift ? 'text-emerald-400' : 'text-gold-300/80'
              }`}
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">
                {currentShift ? 'Shift Open' : 'Shift Closed'}
              </div>
              <div className="truncate text-[11px] tabular-nums text-brand-200/75">
                {shiftOpenedTime || 'No active register'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShiftModalOpen(true)}
            className="mt-2.5 w-full rounded-lg border border-white/15 bg-white/[0.1] py-1.5 text-xs font-semibold text-white transition hover:bg-white/[0.18]"
          >
            {currentShift ? 'Close Shift' : 'Open Shift'}
          </button>
        </div>

        <div className="relative border-t border-white/10 pt-2.5">
          <button
            type="button"
            onClick={() => setProfileMenuOpen(v => !v)}
            className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition hover:bg-white/[0.08]"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-gold-300/35 bg-gold-500/20 text-xs font-bold text-gold-300">
              {cashierDisplay.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-white">
                {cashierDisplay}
              </div>
              <div className="truncate text-[11px] capitalize text-brand-200/75">
                {cashierRole}
              </div>
            </div>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-brand-200/70" />
          </button>
          {profileMenuOpen && (
            <div className="absolute bottom-full left-0 z-30 mb-1.5 w-full overflow-hidden rounded-lg border border-hairline bg-paper py-1 shadow-lg">
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setActiveNav('orders');
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-xs font-medium text-ink hover:bg-paper-inset"
              >
                Sales History
              </button>
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setIsPosModalOpen(false);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-xs font-medium text-ink hover:bg-paper-inset"
              >
                Return to ERP
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const renderCartPanel = () => (
    <div className="flex h-full flex-col bg-paper">
      {/* Invoice Header */}
      <div className="flex shrink-0 items-center justify-between px-5 pb-3 pt-4">
        <h2 className="text-lg font-bold tracking-tight text-ink-heading">Invoice</h2>
        <div className="flex items-center gap-2">
          {cart.length > 0 && (
            <button
              type="button"
              onClick={clearSale}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-danger transition hover:bg-rose-50 dark:hover:bg-rose-500/10"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => setMobileCartOpen(false)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-3 hover:bg-paper-inset lg:hidden"
            aria-label="Close cart"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Customer selector */}
      <div className="shrink-0 px-5 pb-3">
        <div className="relative">
          <select
            value={customerId}
            onChange={e => {
              const nextId = e.target.value;
              setCustomerId(nextId);
              const found = catalog?.customers.find(c => String(c.id) === nextId);
              setIsTaxExempt(Boolean(found?.isTaxExempt));
            }}
            aria-label="Select customer"
            className="h-10 w-full appearance-none rounded-xl border border-hairline bg-paper pl-3.5 pr-9 text-xs font-medium text-ink-heading outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-brand-500/15"
          >
            <option value="">Walk-In Cash Customer</option>
            {(catalog?.customers ?? []).map(c => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
                {c.isTaxExempt ? ' (Tax Exempt)' : ''}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
        </div>
      </div>

      {/* Column header */}
      <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_88px_76px] items-center gap-2 border-b border-hairline px-5 pb-2 text-[11px] font-medium text-ink-3">
        <span>Item</span>
        <span className="text-center">Qty</span>
        <span className="text-right">Total</span>
      </div>

      {/* Scrollable Cart Lines */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2">
        {cart.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center py-10 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-paper-subtle text-ink-4">
              <ShoppingCart className="h-5 w-5" />
            </div>
            <p className="text-sm font-semibold text-ink-heading">No items added</p>
            <p className="mt-1 max-w-[200px] text-xs text-ink-3">
              Tap a product or scan a barcode to start a sale
            </p>
          </div>
        ) : (
          <div className="divide-y divide-hairline">
            {cart.map(line => (
              <div
                key={line.key}
                className="grid grid-cols-[minmax(0,1fr)_88px_76px] items-start gap-2 py-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-ink-heading">
                    {line.description}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] tabular-nums text-ink-3">
                    <span>{formatCurrency(line.unitPrice, currency)}</span>
                    <button
                      type="button"
                      onClick={() => removeCartLine(line.key)}
                      aria-label={`Remove ${line.description}`}
                      className="text-ink-4 transition hover:text-danger"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                <div className="flex justify-center pt-0.5">
                  <div className="inline-flex items-center rounded-lg border border-hairline bg-paper-subtle">
                    <button
                      type="button"
                      onClick={() => updateCartQty(line.key, -1)}
                      aria-label={`Decrease ${line.description} quantity`}
                      className="px-1.5 py-1 text-ink-2 transition hover:text-ink-heading"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="min-w-[22px] text-center font-mono font-semibold tabular-nums text-ink-heading">
                      {line.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => updateCartQty(line.key, 1)}
                      aria-label={`Increase ${line.description} quantity`}
                      className="px-1.5 py-1 text-ink-2 transition hover:text-ink-heading"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                <div className="pt-1 text-right font-semibold tabular-nums text-ink-heading">
                  {formatCurrency(line.quantity * line.unitPrice, currency)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Payment Summary & CTA */}
      <div className="shrink-0 space-y-3 border-t border-hairline bg-paper px-5 pb-5 pt-3.5">
        <div className="rounded-2xl border border-hairline bg-paper-subtle p-4">
          <div className="mb-2.5 text-sm font-bold text-ink-heading">Payment Summary</div>
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between text-ink-2">
              <span>Sub Total</span>
              <span className="font-semibold tabular-nums text-ink-heading">
                {formatCurrency(totals.grossSubtotal, currency)}
              </span>
            </div>
            {totals.totalDiscount > 0 && (
              <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                <span>Discount</span>
                <span className="font-semibold tabular-nums">
                  −{formatCurrency(totals.totalDiscount, currency)}
                </span>
              </div>
            )}
            <div className="flex justify-between text-ink-2">
              <span>Tax ({isTaxExempt ? 0 : taxRate}%)</span>
              <span className="font-semibold tabular-nums text-ink-heading">
                {formatCurrency(totals.taxAmount, currency)}
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-hairline pt-2 text-sm font-bold text-ink-heading">
              <span>Total Payment</span>
              <span className="font-bold tabular-nums">
                {formatCurrency(totals.total, currency)}
              </span>
            </div>
          </div>

          <div className="mt-3.5 grid grid-cols-3 gap-1 rounded-xl bg-paper-inset/80 p-1">
            {(
              [
                { id: 'cash', label: 'Cash', icon: Banknote },
                { id: 'mobile_money', label: 'Mobile money', icon: Smartphone },
                { id: 'card', label: 'Card', icon: CreditCard },
              ] as const
            ).map(opt => {
              const Icon = opt.icon;
              const active = tenderMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTenderMode(opt.id)}
                  className={`flex flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-2 text-[11px] font-semibold transition ${
                    active
                      ? 'border border-hairline bg-paper text-brand-700 shadow-xs dark:text-brand-300'
                      : 'border border-transparent text-ink-2 hover:text-ink-heading'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={() => openPaymentScreen()}
          disabled={cart.length === 0}
          className="flex h-12 w-full items-center justify-center rounded-xl bg-brand-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Complete Sale
        </button>
      </div>
    </div>
  );

  return (
    <div
      className="app-canvas fixed inset-0 z-40 flex h-screen w-screen overflow-hidden text-ink"
      data-testid="pos-workspace"
    >
      {/* Desktop Slim Icon Rail */}
      <aside className="hidden w-[60px] shrink-0 flex-col items-center justify-between border-r border-hairline bg-paper py-3.5 lg:flex">
        <div className="flex flex-col items-center gap-2">
          {navItems.map(item => {
            const Icon = item.icon;
            const active =
              activeNav === item.id || (item.id === 'reports' && activeNav === 'orders');
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-label={item.label}
                onClick={() => {
                  setActiveNav(item.id);
                  if (item.id === 'sales' && stage !== 'browse') setStage('browse');
                }}
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  active
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                    : 'text-ink-3 hover:bg-paper-subtle hover:text-ink-heading'
                }`}
              >
                <Icon className="h-5 w-5" />
              </button>
            );
          })}
          <button
            type="button"
            title={currentShift ? 'Shift Open — Manage' : 'Open Shift'}
            aria-label="Manage shift"
            onClick={() => setShiftModalOpen(true)}
            className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
              currentShift
                ? 'text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/10'
                : 'text-gold-600 hover:bg-gold-100/70 dark:text-gold-300'
            }`}
          >
            <Sun className="h-5 w-5" />
          </button>
        </div>

        <button
          type="button"
          title="Back to ERP"
          aria-label="Back to ERP"
          onClick={() => setIsPosModalOpen(false)}
          className="flex h-10 w-10 items-center justify-center rounded-xl text-ink-3 transition hover:bg-paper-subtle hover:text-ink-heading"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
      </aside>

      {/* Mobile Nav Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-brand-950/50 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 h-full w-64 border-r border-brand-900/40 bg-gradient-to-b from-brand-800 to-brand-900 shadow-xl dark:from-[#072824] dark:to-[#051c19]">
            {renderLeftRailContent()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">

        {/* Mobile Top Header */}
        <div className="flex items-center justify-between border-b border-hairline bg-paper px-4 py-2.5 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-hairline text-ink-2 hover:bg-paper-inset"
            aria-label="Open POS menu"
          >
            <Menu className="h-4.5 w-4.5" />
          </button>
          <span className="text-sm font-bold tracking-tight text-ink-heading">
            {companyName.split(' ')[0]} POS
          </span>
          {activeNav === 'sales' && stage === 'browse' ? (
            <button
              type="button"
              onClick={() => setMobileCartOpen(true)}
              className="btn btn-primary btn-sm gap-1.5"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
              <span className="tabular-nums">{cartItemCount}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setIsPosModalOpen(false)}
              className="text-xs font-semibold text-ink-3 hover:text-ink-heading"
            >
              ERP
            </button>
          )}
        </div>

        {/* Route Views */}
        {activeNav === 'reports' && <PosReportsPanel />}

        {activeNav === 'inventory' && (
          <PosInventoryView
            items={catalog?.items ?? []}
            currency={currency}
            showPictures={showPictures}
            onAddToCart={handleProductClick}
            dateLabel={dateLabel}
            timeLabel={timeLabel}
          />
        )}

        {activeNav === 'customers' && (
          <PosCustomersView
            customers={catalog?.customers ?? []}
            selectedCustomerId={customerId}
            currency={currency}
            dateLabel={dateLabel}
            timeLabel={timeLabel}
            onSelectCustomer={cust => {
              setCustomerId(String(cust.id));
              setIsTaxExempt(Boolean(cust.isTaxExempt));
              triggerShortcutNotice(`Customer set to ${cust.name}`, 'info');
              setActiveNav('sales');
              setStage('browse');
            }}
          />
        )}

        {activeNav === 'orders' && (
          <PosOrdersView
            orders={catalog?.recentOrders ?? []}
            currency={currency}
            dateLabel={dateLabel}
            timeLabel={timeLabel}
            onBackToReports={() => setActiveNav('reports')}
            onPrintReceipt={handlePrintOrderReceipt}
            onSendWhatsApp={order => void handleSendWhatsApp(order)}
            onVoidOrder={order => setConfirmVoidOrder(order)}
          />
        )}

        {activeNav === 'settings' && (
          <PosSettingsView
            catalog={catalog}
            currency={currency}
            dateLabel={dateLabel}
            timeLabel={timeLabel}
            onShiftChanged={() => {
              void loadShift();
              void loadCatalog();
            }}
          />
        )}

        {activeNav === 'sales' && (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Center Catalog Column */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 py-4 sm:px-6">
              {/* Top Search, Online Status & Cashier */}
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex h-10 min-w-[200px] max-w-[440px] flex-1 items-center rounded-xl border border-hairline bg-paper px-3.5 transition focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-500/15">
                  <Search className="mr-2.5 h-4 w-4 shrink-0 text-ink-3" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    onKeyDown={e => void handleSearchKeyDown(e)}
                    placeholder="Search item, service or SKU"
                    aria-label="Search item, service or SKU"
                    className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-4"
                  />
                </div>

                <div className="flex shrink-0 items-center gap-4">
                  <OnlineStatusBanner compact />
                  <button
                    type="button"
                    onClick={() => setShiftModalOpen(true)}
                    className="hidden text-right leading-tight transition hover:opacity-80 sm:block"
                  >
                    <div className="text-xs font-semibold text-ink-heading">
                      {cashierDisplay}
                    </div>
                    <div className="text-[11px] capitalize text-ink-3">
                      {cashierRole} · {currentShift ? 'Shift open' : 'No active shift'}
                    </div>
                  </button>
                </div>
              </div>

              {/* Row 1: Category Cards */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {(
                  [
                    {
                      id: 'all',
                      label: 'All Items',
                      subtitle: `${categoryCounts.all} items`,
                      icon: Home,
                    },
                    {
                      id: 'printing_service',
                      label: 'Printing',
                      subtitle: `${categoryCounts.printing_service} services`,
                      icon: Printer,
                    },
                    {
                      id: 'printed_product',
                      label: 'Printed Products',
                      subtitle: `${categoryCounts.printed_product} items`,
                      icon: BookOpen,
                    },
                    {
                      id: 'stationery',
                      label: 'Stationery',
                      subtitle: `${categoryCounts.stationery} in stock`,
                      icon: PencilLine,
                    },
                  ] as const
                ).map(tab => {
                  const Icon = tab.icon;
                  const active = categoryTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategoryTab(tab.id)}
                      className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition ${
                        active
                          ? 'border-brand-600 bg-brand-600 text-white shadow-sm'
                          : 'border-hairline bg-paper text-ink-heading hover:border-brand-300 dark:hover:border-brand-500/40'
                      }`}
                    >
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                          active ? 'bg-white text-brand-700' : 'bg-paper-subtle text-ink-2'
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-semibold">{tab.label}</span>
                        <span
                          className={`block truncate text-[11px] tabular-nums ${
                            active ? 'text-white/80' : 'text-ink-3'
                          }`}
                        >
                          {tab.subtitle}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Row 2: Real Quick Actions */}
              <div className="mb-4 mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <button
                  type="button"
                  onClick={() => setShowQuickPrint(true)}
                  className="flex items-center gap-3 rounded-xl border border-hairline bg-paper px-3.5 py-2.5 text-left transition hover:border-gold-300"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gold-100/80 text-gold-600 dark:bg-gold-500/15 dark:text-gold-300">
                    <Sparkles className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-ink-heading">
                      Quick Print
                    </span>
                    <span className="block truncate text-[11px] text-ink-3">Cost a print job</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowCustomForm(v => !v)}
                  className="flex items-center gap-3 rounded-xl border border-hairline bg-paper px-3.5 py-2.5 text-left transition hover:border-brand-300"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-subtle text-ink-2">
                    <PlusSquare className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-ink-heading">
                      Custom
                    </span>
                    <span className="block truncate text-[11px] text-ink-3">Add a line</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShiftModalOpen(true)}
                  className="flex items-center gap-3 rounded-xl border border-hairline bg-paper px-3.5 py-2.5 text-left transition hover:border-brand-300"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-subtle text-ink-2">
                    <Sun className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-ink-heading">
                      Shift
                    </span>
                    <span className="block truncate text-[11px] text-ink-3">
                      {currentShift ? 'Open register' : 'Start register'}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveNav('orders')}
                  className="flex items-center gap-3 rounded-xl border border-hairline bg-paper px-3.5 py-2.5 text-left transition hover:border-brand-300"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-subtle text-ink-2">
                    <ReceiptText className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-ink-heading">
                      Receipts
                    </span>
                    <span className="block truncate text-[11px] tabular-nums text-ink-3">
                      {catalog?.recentOrders.length || 0} orders
                    </span>
                  </span>
                </button>
              </div>

              {showCustomForm && (
                <form
                  onSubmit={handleAddCustomItem}
                  className="mb-4 grid grid-cols-1 gap-2 rounded-xl border border-brand-200 bg-paper p-3 sm:grid-cols-[1.8fr_0.9fr_0.6fr_auto] dark:border-brand-500/30"
                >
                  <input
                    type="text"
                    value={customDesc}
                    onChange={e => setCustomDesc(e.target.value)}
                    placeholder="Custom item or job description"
                    className="app-input text-xs"
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={customPrice}
                    onChange={e => setCustomPrice(e.target.value)}
                    placeholder={`Unit price (${currency})`}
                    className="app-input app-input-mono text-xs"
                  />
                  <input
                    type="number"
                    min="1"
                    value={customQty}
                    onChange={e => setCustomQty(e.target.value)}
                    placeholder="Qty"
                    className="app-input app-input-mono text-xs"
                  />
                  <button type="submit" className="btn btn-primary shrink-0 px-4 text-xs">
                    Add
                  </button>
                </form>
              )}

              {error && (
                <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {error}
                </div>
              )}

              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-base font-bold tracking-tight text-ink-heading">
                  {categoryTab === 'all'
                    ? 'All Items Menu'
                    : categoryTab === 'printing_service'
                      ? 'Printing Services'
                      : categoryTab === 'printed_product'
                        ? 'Printed Products'
                        : 'Stationery'}
                </h3>
                <span className="text-xs tabular-nums text-ink-3">
                  {filteredItems.length} {filteredItems.length === 1 ? 'item' : 'items'}
                </span>
              </div>

              {/* Product Grid */}
              <div className="min-h-0 flex-1 overflow-y-auto pb-4 pr-0.5">
                {loading && !catalog ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {Array.from({ length: 9 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="skeleton h-[86px] rounded-2xl border border-hairline"
                      />
                    ))}
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-dashed border-hairline-strong bg-paper/60 text-center">
                    <Package className="mb-2 h-8 w-8 text-ink-4" />
                    <p className="text-sm font-semibold text-ink-2">No products found</p>
                    <p className="text-xs text-ink-3">
                      Try another category or clear your search filter
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {filteredItems.map(item => {
                      const outOfStock = item.availableQty !== null && item.availableQty <= 0;
                      const qtyInCart = cartQtyByItemId.get(item.id) || 0;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleProductClick(item)}
                          disabled={outOfStock}
                          className={`group flex items-center gap-3 rounded-2xl border bg-paper p-3.5 text-left transition hover:border-brand-400 hover:shadow-xs disabled:cursor-not-allowed disabled:opacity-55 ${
                            qtyInCart > 0
                              ? 'border-brand-600 ring-1 ring-brand-500/20'
                              : 'border-hairline'
                          }`}
                        >
                          {showPictures && item.imageUrl ? (
                            <ItemThumbnail
                              src={item.imageUrl}
                              alt={item.name}
                              showPlaceholder
                              size="md"
                              className="rounded-xl"
                            />
                          ) : (
                            <ProductTypeTile itemType={item.itemType} />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold text-ink-heading">
                              {item.name}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-ink-3">
                              {item.availableQty !== null
                                ? `${item.sku} · ${outOfStock ? 'Out of stock' : `${item.availableQty} in stock`}`
                                : item.sku}
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2">
                              <span className="text-sm font-bold tabular-nums text-ink-heading">
                                {formatCurrency(item.salesPrice, currency)}
                              </span>
                              {qtyInCart > 0 && (
                                <span className="text-[11px] font-bold tabular-nums text-brand-700 dark:text-brand-300">
                                  ×{qtyInCart}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Desktop Right Invoice Panel */}
            <aside className="hidden w-[372px] shrink-0 border-l border-hairline lg:block xl:w-[396px]">
              {renderCartPanel()}
            </aside>
          </div>
        )}
      </div>

      {/* Mobile Cart Drawer */}
      {mobileCartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end lg:hidden">
          <div
            className="fixed inset-0 bg-brand-950/45 backdrop-blur-[1px]"
            onClick={() => setMobileCartOpen(false)}
          />
          <aside className="relative z-10 h-full w-full max-w-sm border-l border-hairline shadow-2xl">
            {renderCartPanel()}
          </aside>
        </div>
      )}

      {/* Variant Picker Overlay */}
      {variantPickerItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-brand-950/45 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-xl border border-hairline bg-paper p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between border-b border-hairline pb-3">
              <h3 className="text-base font-bold text-ink-heading">
                Select Variant — {variantPickerItem.name}
              </h3>
              <button
                type="button"
                onClick={() => setVariantPickerItem(null)}
                className="rounded-lg p-1 text-ink-3 hover:bg-paper-inset hover:text-ink-heading"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2">
              {variantPickerItem.variants.map(v => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => {
                    addVariantLine(variantPickerItem, v);
                    setVariantPickerItem(null);
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-hairline bg-paper-subtle/50 px-4 py-3 text-left transition hover:border-brand-500 hover:bg-brand-50/50 dark:hover:bg-brand-500/10"
                >
                  <div>
                    <div className="text-sm font-semibold text-ink-heading">
                      {v.variantName}
                    </div>
                    <div className="font-mono text-xs text-ink-3">
                      {v.sku} · {v.onHand} in stock
                    </div>
                  </div>
                  <span className="text-sm font-bold tabular-nums text-brand-700 dark:text-brand-300">
                    {formatCurrency(v.salesPrice, currency)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Shift Open/Close Drawer Modal */}
      {shiftModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-brand-950/45 p-4 backdrop-blur-[1px]">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-hairline bg-paper p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between border-b border-hairline pb-3">
              <h3 className="text-base font-bold text-ink-heading">
                Register Shift & Cash Drawer
              </h3>
              <button
                type="button"
                onClick={() => setShiftModalOpen(false)}
                className="rounded-lg p-1 text-ink-3 hover:bg-paper-inset hover:text-ink-heading"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ShiftManager
              onShiftChange={() => {
                void loadShift();
                void loadCatalog();
              }}
            />
          </div>
        </div>
      )}

      {/* Confirm Void Modal */}
      {confirmVoidOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-brand-950/45 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-sm rounded-xl border border-hairline bg-paper p-5 shadow-xl">
            <h3 className="text-base font-bold text-ink-heading">
              Void Order {confirmVoidOrder.receiptNumber}?
            </h3>
            <p className="mt-1.5 text-sm text-ink-3">
              This will reverse the accounting entry and return stocked items to inventory.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmVoidOrder(null)}
                className="btn btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmVoid()}
                className="btn bg-rose-600 text-white hover:bg-rose-700"
              >
                Confirm Void
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Modal (Ref 2) */}
      <PosPaymentModal
        open={activeNav === 'sales' && stage === 'payment'}
        onClose={() => setStage('browse')}
        currency={currency}
        catalog={catalog}
        cart={cart}
        totals={totals}
        customerName={selectedCustomer?.name || walkInName}
        customerSubtitle={currentShift ? 'Active register shift' : 'Walk-In Counter Sale'}
        customerIsCreditEligible={Boolean(selectedCustomer)}
        customerCreditLimit={selectedCustomer?.creditLimit ?? null}
        customerBalance={selectedCustomer?.balance ?? 0}
        dateLabel={dateLabel}
        timeLabel={timeLabel}
        taxRate={taxRate}
        onTaxRateChange={setTaxRate}
        isTaxExempt={isTaxExempt}
        onTaxExemptChange={setIsTaxExempt}
        tenderMode={tenderMode}
        setTenderMode={setTenderMode}
        depositAccountId={depositAccountId}
        setDepositAccountId={setDepositAccountId}
        amountTendered={amountTendered}
        setAmountTendered={setAmountTendered}
        referenceNumber={referenceNumber}
        setReferenceNumber={setReferenceNumber}
        splitTenders={splitTenders}
        setSplitTenders={setSplitTenders}
        promoCode={promoCode}
        setPromoCode={setPromoCode}
        onApplyPromo={handleApplyPromo}
        referralCode={referralCode}
        setReferralCode={setReferralCode}
        submitting={submitting}
        error={paymentError}
        onPayNow={() => void handleCompleteSale()}
      />

      {/* Payment Success Modal (Ref 3) */}
      <PosPaymentSuccessModal
        open={activeNav === 'sales' && stage === 'complete' && Boolean(completedOrder)}
        order={completedOrder}
        currency={currency}
        paymentTimeLabel={`${dateLabel} ${timeLabel}`}
        onNewOrder={startNewSale}
        onPrintReceipt={handlePrintOrderReceipt}
        whatsappPhone={whatsappPhone}
        onWhatsappPhoneChange={setWhatsappPhone}
        onSendWhatsApp={(order, phone) => void handleSendWhatsApp(order, phone)}
        whatsappBusy={whatsappBusy}
      />

      {/* Quick Print Job Capture */}
      <QuickPrintJobModal
        open={showQuickPrint}
        onClose={() => setShowQuickPrint(false)}
        targetLabel="POS Sale"
        onAdd={draft => {
          addQuickPrintJob(draft);
          setShowQuickPrint(false);
        }}
      />
    </div>
  );
};
