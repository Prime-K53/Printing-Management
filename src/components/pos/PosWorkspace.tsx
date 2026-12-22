import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Banknote,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  Home,
  Layers,
  Menu,
  MessageCircle,
  Minus,
  MoreHorizontal,
  Package,
  Plus,
  Printer,
  RotateCcw,
  ScanLine,
  Search,
  Settings,
  ShoppingCart,
  Sparkles,
  Sun,
  Tag,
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
import { PosPaymentView } from './PosPaymentView';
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

const ProductFallbackIcon: React.FC<{ itemType: string }> = ({ itemType }) => {
  if (itemType === 'printing_service') {
    return <Printer className="h-9 w-9 text-brand-600/80 dark:text-brand-400/80" />;
  }
  if (itemType === 'stationery') {
    return <BookOpen className="h-9 w-9 text-gold-600/85 dark:text-gold-300/85" />;
  }
  return <Layers className="h-9 w-9 text-brand-500/80 dark:text-brand-300/80" />;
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
      {/* Cart Header */}
      <div className="flex items-center justify-between border-b border-hairline bg-paper-subtle px-5 py-3.5">
        <div className="flex items-center gap-2">
          <ShoppingCart className="h-4 w-4 text-brand-600 dark:text-brand-400" />
          <h2 className="text-sm font-bold text-ink-heading">
            Current Sale{' '}
            <span className="font-medium tabular-nums text-ink-3">({cartItemCount} {cartItemCount === 1 ? 'item' : 'items'})</span>
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {cart.length > 0 && (
            <button
              type="button"
              onClick={clearSale}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-danger transition hover:bg-rose-50 dark:hover:bg-rose-500/10"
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
      <div className="border-b border-hairline px-5 py-2.5">
        <select
          value={customerId}
          onChange={e => {
            const nextId = e.target.value;
            setCustomerId(nextId);
            const found = catalog?.customers.find(c => String(c.id) === nextId);
            setIsTaxExempt(Boolean(found?.isTaxExempt));
          }}
          aria-label="Select customer"
          className="app-input text-xs font-medium"
        >
          <option value="">Walk-In Cash Customer</option>
          {(catalog?.customers ?? []).map(c => (
            <option key={c.id} value={String(c.id)}>
              {c.name}
              {c.isTaxExempt ? ' (Tax Exempt)' : ''}
            </option>
          ))}
        </select>
      </div>

      {/* Scrollable Cart Lines */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
        {cart.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center py-10 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-lg border border-hairline bg-paper-subtle text-ink-3">
              <ShoppingCart className="h-5 w-5" />
            </div>
            <p className="text-sm font-semibold text-ink-heading">
              Cart is empty
            </p>
            <p className="mt-1 max-w-[200px] text-xs text-ink-3">
              Tap a product or scan a barcode to start a sale
            </p>
          </div>
        ) : (
          <div className="divide-y divide-hairline">
            {cart.map(line => (
              <div key={line.key} className="flex items-center gap-3 py-3">
                {showPictures ? (
                  <ItemThumbnail
                    src={line.imageUrl}
                    alt={line.description}
                    showPlaceholder
                    size="sm"
                    className="rounded-lg border-hairline bg-paper-subtle"
                  />
                ) : (
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-brand-200/70 bg-brand-50 text-xs font-bold text-brand-700 dark:border-brand-500/25 dark:bg-brand-500/15 dark:text-brand-300">
                    {line.description.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-ink-heading">
                    {line.description}
                  </div>
                  <div className="text-[11px] tabular-nums text-ink-3">
                    {formatCurrency(line.unitPrice, currency)}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <div className="inline-flex items-center rounded-md border border-hairline bg-paper-subtle">
                      <button
                        type="button"
                        onClick={() => updateCartQty(line.key, -1)}
                        aria-label={`Decrease ${line.description} quantity`}
                        className="px-2 py-1 text-ink-2 transition hover:text-ink-heading"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="min-w-[24px] text-center text-xs font-semibold tabular-nums text-ink-heading">
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(line.key, 1)}
                        aria-label={`Increase ${line.description} quantity`}
                        className="px-2 py-1 text-ink-2 transition hover:text-ink-heading"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold tabular-nums text-ink-heading">
                        {formatCurrency(line.quantity * line.unitPrice, currency)}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeCartLine(line.key)}
                        aria-label={`Remove ${line.description}`}
                        className="text-ink-4 transition hover:text-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Coupon & Totals Footer */}
      <div className="border-t border-hairline bg-paper-subtle/60 px-5 py-4">
        <div className="mb-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink-2">
            <Tag className="h-3.5 w-3.5 text-gold-600 dark:text-gold-300" />
            Coupon Code
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={promoCode}
              onChange={e => setPromoCode(e.target.value.toUpperCase())}
              placeholder="Enter code..."
              aria-label="Coupon code"
              className="app-input min-w-0 flex-1 text-xs font-medium uppercase"
            />
            <button
              type="button"
              onClick={handleApplyPromo}
              className="btn btn-primary shrink-0 px-3.5 text-xs"
            >
              Apply
            </button>
          </div>
        </div>

        <div className="space-y-1.5 text-xs">
          <div className="flex justify-between text-ink-3">
            <span>Subtotal</span>
            <span className="font-semibold tabular-nums text-ink">
              {formatCurrency(totals.grossSubtotal, currency)}
            </span>
          </div>
          <div className="flex justify-between text-ink-3">
            <span>Discount</span>
            <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              - {formatCurrency(totals.totalDiscount, currency)}
            </span>
          </div>
          <div className="flex justify-between text-ink-3">
            <span>Tax ({isTaxExempt ? 'Exempt' : `${taxRate}%`})</span>
            <span className="font-semibold tabular-nums text-ink">
              {formatCurrency(totals.taxAmount, currency)}
            </span>
          </div>
        </div>

        <div className="my-3 flex items-center justify-between rounded-lg border border-brand-200/80 bg-brand-50 px-4 py-2.5 dark:border-brand-500/30 dark:bg-brand-500/15">
          <span className="text-sm font-bold text-ink-heading">Total</span>
          <span className="text-xl font-bold tabular-nums text-ink-heading">
            {formatCurrency(totals.total, currency)}
          </span>
        </div>

        <div className="mb-3 grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => openPaymentScreen('cash')}
            disabled={cart.length === 0}
            className="flex flex-col items-center gap-1 rounded-lg border border-hairline bg-paper py-2 text-xs font-semibold text-ink-2 transition hover:border-brand-400/70 hover:bg-brand-50/50 hover:text-brand-700 disabled:opacity-40 dark:hover:bg-brand-500/10 dark:hover:text-brand-300"
          >
            <Banknote className="h-4 w-4" />
            Cash
          </button>
          <button
            type="button"
            onClick={() => openPaymentScreen('card')}
            disabled={cart.length === 0}
            className="flex flex-col items-center gap-1 rounded-lg border border-hairline bg-paper py-2 text-xs font-semibold text-ink-2 transition hover:border-brand-400/70 hover:bg-brand-50/50 hover:text-brand-700 disabled:opacity-40 dark:hover:bg-brand-500/10 dark:hover:text-brand-300"
          >
            <CreditCard className="h-4 w-4" />
            Card
          </button>
          <button
            type="button"
            onClick={() => openPaymentScreen('split')}
            disabled={cart.length === 0}
            className="flex flex-col items-center gap-1 rounded-lg border border-hairline bg-paper py-2 text-xs font-semibold text-ink-2 transition hover:border-brand-400/70 hover:bg-brand-50/50 hover:text-brand-700 disabled:opacity-40 dark:hover:bg-brand-500/10 dark:hover:text-brand-300"
          >
            <MoreHorizontal className="h-4 w-4" />
            More
          </button>
        </div>

        <button
          type="button"
          onClick={() => openPaymentScreen()}
          disabled={cart.length === 0}
          className="btn btn-primary btn-lg w-full"
        >
          <CreditCard className="h-4 w-4" />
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
      {/* Desktop Left Rail — matches ERP Forest Teal sidebar */}
      <aside className="hidden w-[224px] shrink-0 border-r border-brand-900/40 bg-gradient-to-b from-brand-800 to-brand-900 lg:block dark:border-white/[0.08] dark:from-[#072824] dark:to-[#051c19]">
        {renderLeftRailContent()}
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
        <OnlineStatusBanner />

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
        {activeNav === 'reports' && (
          <PosReportsPanel
            currency={currency}
            companyName={companyName}
            showPictures={showPictures}
            dateLabel={dateLabel}
            timeLabel={timeLabel}
            onViewAllProducts={() => setActiveNav('inventory')}
            onViewAllOrders={() => setActiveNav('orders')}
            onOpenReceipt={(_receiptNo, orderId) => {
              const found = catalog?.recentOrders.find(o => o.id === orderId);
              if (found) handlePrintOrderReceipt(found);
            }}
          />
        )}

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

        {activeNav === 'sales' && stage === 'payment' && (
          <PosPaymentView
            currency={currency}
            catalog={catalog}
            cart={cart}
            totals={totals}
            customerName={selectedCustomer?.name || walkInName}
            customerIsCreditEligible={Boolean(selectedCustomer)}
            customerCreditLimit={selectedCustomer?.creditLimit ?? null}
            customerBalance={selectedCustomer?.balance ?? 0}
            taxRateLabel={taxRate}
            isTaxExempt={isTaxExempt}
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
            onBackToSale={() => setStage('browse')}
            onCancelSale={clearSale}
            onCompleteSale={() => void handleCompleteSale()}
            dateLabel={dateLabel}
            timeLabel={timeLabel}
            showPictures={showPictures}
          />
        )}

        {activeNav === 'sales' && stage === 'complete' && completedOrder && (
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
            <div className="w-full max-w-md rounded-xl border border-hairline bg-paper p-8 text-center shadow-xs">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-ink-heading">
                Sale Complete
              </h1>
              <p className="mt-1 text-sm text-ink-3">
                Receipt <span className="font-mono font-semibold text-ink-heading">{completedOrder.receiptNumber}</span> posted to accounting
              </p>

              <div className="my-6 space-y-2 rounded-lg border border-hairline bg-paper-subtle p-4 text-sm">
                <div className="flex justify-between">
                  <span className="text-ink-3">Total Paid</span>
                  <span className="font-bold tabular-nums text-ink-heading">
                    {formatCurrency(completedOrder.total, currency)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-3">Payment Method</span>
                  <span className="font-semibold capitalize text-ink">
                    {completedOrder.tenderMode.replace('_', ' ')}
                  </span>
                </div>
                {completedOrder.changeDue > 0 && (
                  <div className="flex justify-between border-t border-hairline pt-2">
                    <span className="font-medium text-emerald-700 dark:text-emerald-400">Change Due</span>
                    <span className="font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(completedOrder.changeDue, currency)}
                    </span>
                  </div>
                )}
              </div>

              <div className="mb-4 flex gap-2">
                <input
                  type="text"
                  value={whatsappPhone}
                  onChange={e => setWhatsappPhone(e.target.value)}
                  placeholder="Customer WhatsApp number"
                  className="app-input min-w-0 flex-1 text-xs"
                />
                <button
                  type="button"
                  disabled={whatsappBusy}
                  onClick={() => void handleSendWhatsApp(completedOrder, whatsappPhone)}
                  className="btn btn-emerald shrink-0 text-xs"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  Send
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => handlePrintOrderReceipt(completedOrder)}
                  className="btn btn-secondary btn-lg"
                >
                  <Printer className="h-4 w-4" />
                  Print Receipt
                </button>
                <button
                  type="button"
                  onClick={startNewSale}
                  className="btn btn-primary btn-lg"
                >
                  <RotateCcw className="h-4 w-4" />
                  New Sale
                </button>
              </div>
            </div>
          </div>
        )}

        {activeNav === 'sales' && stage === 'browse' && (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Center Catalog Column */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 py-4 sm:px-6">
              {/* Top Search & Live Clock */}
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex min-w-[220px] flex-1 items-center rounded-lg border border-hairline bg-paper px-3.5 py-2 transition focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-500/15">
                  <Search className="mr-2.5 h-4 w-4 shrink-0 text-ink-3" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    onKeyDown={e => void handleSearchKeyDown(e)}
                    placeholder="Search products by name or scan barcode..."
                    aria-label="Search products by name or scan barcode"
                    className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-4"
                  />
                  <button
                    type="button"
                    onClick={() => searchInputRef.current?.focus()}
                    title="Scan barcode"
                    className="ml-2 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition hover:bg-paper-inset hover:text-brand-600 dark:hover:text-brand-300"
                  >
                    <ScanLine className="h-4 w-4" />
                  </button>
                </div>

                <div className="hidden items-center gap-3 text-xs font-medium text-ink-3 xl:flex">
                  <span className="tabular-nums">{dateLabel}</span>
                  <span className="text-hairline-strong">|</span>
                  <span className="tabular-nums">{timeLabel}</span>
                </div>
              </div>

              {/* Category Tabs & Quick Actions */}
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'printing_service', label: 'Printing Services' },
                      { id: 'printed_product', label: 'Printed Products' },
                      { id: 'stationery', label: 'Stationery' },
                    ] as const
                  ).map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategoryTab(tab.id)}
                      className={`shrink-0 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                        categoryTab === tab.id
                          ? 'bg-brand-600 text-white shadow-xs'
                          : 'border border-hairline bg-paper text-ink-2 hover:border-brand-300 hover:text-ink-heading dark:hover:border-brand-500/40'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowQuickPrint(true)}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-gold-300/80 bg-gold-100/75 px-3 py-2 text-xs font-semibold text-gold-600 transition hover:bg-gold-100 dark:border-gold-500/35 dark:bg-gold-500/15 dark:text-gold-300"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Quick Print
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCustomForm(v => !v)}
                    className="btn btn-secondary shrink-0 px-3 py-2 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Custom
                  </button>
                </div>
              </div>

              {showCustomForm && (
                <form
                  onSubmit={handleAddCustomItem}
                  className="mb-4 grid grid-cols-1 gap-2 rounded-lg border border-brand-200 bg-paper p-3 sm:grid-cols-[1.8fr_0.9fr_0.6fr_auto] dark:border-brand-500/30"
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
                  <button
                    type="submit"
                    className="btn btn-primary shrink-0 px-4 text-xs"
                  >
                    Add
                  </button>
                </form>
              )}

              {error && (
                <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {error}
                </div>
              )}

              {/* Product Grid */}
              <div className="min-h-0 flex-1 overflow-y-auto pb-4 pr-0.5">
                {loading && !catalog ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                    {Array.from({ length: 8 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="skeleton h-48 rounded-lg border border-hairline"
                      />
                    ))}
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div className="flex h-64 flex-col items-center justify-center rounded-lg border border-dashed border-hairline-strong bg-paper/60 text-center">
                    <Package className="mb-2 h-8 w-8 text-ink-4" />
                    <p className="text-sm font-semibold text-ink-2">
                      No products found
                    </p>
                    <p className="text-xs text-ink-3">
                      Try another category or clear your search filter
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                    {filteredItems.map(item => {
                      const outOfStock = item.availableQty !== null && item.availableQty <= 0;
                      const lowStock =
                        item.availableQty !== null &&
                        item.availableQty > 0 &&
                        item.availableQty <= 10;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleProductClick(item)}
                          disabled={outOfStock}
                          className="group flex flex-col overflow-hidden rounded-lg border border-hairline bg-paper p-3 text-left transition hover:border-brand-400/75 hover:shadow-xs disabled:cursor-not-allowed disabled:opacity-55 dark:hover:border-brand-400/50"
                        >
                          <div className="mb-3 flex h-28 w-full items-center justify-center overflow-hidden rounded-md bg-paper-subtle transition group-hover:bg-brand-50/70 dark:group-hover:bg-brand-500/10">
                            {showPictures && item.imageUrl ? (
                              <img
                                src={item.imageUrl}
                                alt={item.name}
                                className="h-full w-full object-contain p-2 transition group-hover:scale-105"
                              />
                            ) : (
                              <ProductFallbackIcon itemType={item.itemType} />
                            )}
                          </div>
                          <div className="truncate text-sm font-semibold text-ink-heading">
                            {item.name}
                          </div>
                          <div className="mt-1 flex items-center justify-between gap-2">
                            <span className="text-sm font-bold tabular-nums text-brand-700 dark:text-brand-300">
                              {formatCurrency(item.salesPrice, currency)}
                            </span>
                            {item.availableQty !== null && (
                              <span
                                className={`text-[11px] font-medium tabular-nums ${
                                  outOfStock
                                    ? 'text-danger'
                                    : lowStock
                                      ? 'text-warning'
                                      : 'text-ink-3'
                                }`}
                              >
                                {outOfStock ? 'Out' : `${item.availableQty} left`}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Desktop Right Cart Panel */}
            <aside className="hidden w-[348px] shrink-0 border-l border-hairline lg:block">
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
