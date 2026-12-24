import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import {
  ArrowLeft,
  Banknote,
  BarChart3,
  BookOpen,
  ChevronDown,
  CreditCard,
  Layers,
  LayoutGrid,
  Minus,
  Package,
  PencilLine,
  Plus,
  PlusSquare,
  Printer,
  ReceiptText,
  RotateCcw,
  Search,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ApiPosCatalog, smartOpsApi } from '../../services/smartOpsApi';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert, ModalHeader, ModalShell } from '../common/ui';
import { ItemThumbnail } from '../inventory/ItemPictureField';
import { resolvePosPictureLayout, shouldShowItemPictures } from '../../shared/itemPicture';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { OnlineStatusBanner } from '../pos/OnlineStatusBanner';
import { PosReportsPanel } from '../pos/PosReportsPanel';
import { PosPaymentModal } from '../pos/PosPaymentModal';
import { PosPaymentSuccessModal } from '../pos/PosPaymentSuccessModal';
import {
  formatPosDateLabel,
  formatPosTimeLabel,
  type CartLine,
  type PosPreviewTotals,
  type SplitTenderRow,
  type TenderMode,
} from '../pos/posTypes';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { printingApi } from '../../services/printingApi';
import { QuickPrintJobModal, type QuickPrintJobDraft } from './QuickPrintJobModal';
import { normalizePhoneToInternational, type WhatsAppDeliveryState } from '../../shared/whatsapp';
import type { WhatsAppDeliveryDto } from '../../services/whatsappApi';
import {
  confirmWhatsAppSent,
  deliverViaWhatsApp,
  generatePdfFileFromPrimeDoc,
  markWhatsAppCancelled,
  openWhatsAppConversation,
  resolveCountryContextFromProfile,
} from '../../services/whatsappDelivery';

type CatalogTab =
  | 'all'
  | 'printing_service'
  | 'printed_product'
  | 'stationery'
  | 'orders'
  | 'reports';

const ItemTypeTile: React.FC<{ itemType: string }> = ({ itemType }) => {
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

export const PosModal: React.FC = () => {
  const {
    isPosModalOpen,
    setIsPosModalOpen,
    companyProfile,
    triggerShortcutNotice,
    openDocumentPreview,
  } = useAccounting();
  const { user: authUser } = useAuth();

  const [catalog, setCatalog] = useState<ApiPosCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live clock for payment modal & success timestamp
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!isPosModalOpen) return;
    setNow(new Date());
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, [isPosModalOpen]);
  const dateLabel = formatPosDateLabel(now);
  const timeLabel = formatPosTimeLabel(now);

  // Catalog Browse / Orders History Tab
  const [catalogTab, setCatalogTab] = useState<CatalogTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const { width } = useResponsiveHeader();
  const isCompactPos = width < 1024;
  const [mobilePane, setMobilePane] = useState<'catalog' | 'checkout'>('catalog');

  // Quick Photocopy / Print job capture & Custom line
  const [showQuickPrint, setShowQuickPrint] = useState(false);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customDesc, setCustomDesc] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [customQty, setCustomQty] = useState('1');

  // Cart & Customer State
  const [cart, setCart] = useState<CartLine[]>([]);
  const [variantPickerItem, setVariantPickerItem] = useState<ApiPosCatalog['items'][number] | null>(null);
  const [customerId, setCustomerId] = useState<string>('');
  const [walkInName, setWalkInName] = useState('Walk-In Cash Customer');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [showWalkInDetails, setShowWalkInDetails] = useState(false);

  // Promo, Referral, Tax
  const [promoCode, setPromoCode] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [taxRate, setTaxRate] = useState('16');
  const [isTaxExempt, setIsTaxExempt] = useState(false);

  // Server Pricing Preview
  const [preview, setPreview] = useState<{
    grossSubtotal: number;
    promoApplied: { id: number; code: string; name: string } | null;
    promoDiscount: number;
    referralApplied: { id: number; code: string; referrerName: string; rewardAmount: number } | null;
    referralDiscount: number;
    totalDiscount: number;
    netSubtotal: number;
    taxAmount: number;
    total: number;
    lines?: Array<{
      itemId: number | null;
      variantId: number | null;
      description: string;
      qty: number;
      listPrice: number;
      resolvedPrice: number;
      lineTotal: number;
      appliedPriceSource: string;
      appliedRuleName: string | null;
      appliedDiscountPct: number;
      nextTierBreak?: {
        minQty: number;
        unitPrice: number;
        discountPct: number;
        ruleName: string;
      } | null;
    }>;
  } | null>(null);

  // Payment Modal & Method State
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [tenderMode, setTenderMode] = useState<TenderMode>('cash');
  const [depositAccountId, setDepositAccountId] = useState('');
  const [amountTendered, setAmountTendered] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const [splitTenders, setSplitTenders] = useState<SplitTenderRow[]>([]);
  const [sendWhatsAppReceipt, setSendWhatsAppReceipt] = useState(true);
  const [notes, setNotes] = useState('');

  // Checkout & Post-Sale State
  const [submitting, setSubmitting] = useState(false);
  const [completedOrder, setCompletedOrder] = useState<ApiPosCatalog['recentOrders'][number] | null>(
    null
  );
  const [paymentTimeLabel, setPaymentTimeLabel] = useState<string>('');
  const [confirmVoidId, setConfirmVoidId] = useState<number | null>(null);
  const [receiptPhoneInput, setReceiptPhoneInput] = useState('');
  const [receiptDeliveryBusy, setReceiptDeliveryBusy] = useState(false);
  const [receiptDeliveryState, setReceiptDeliveryState] = useState<WhatsAppDeliveryState | null>(null);
  const [receiptDeliveryRecord, setReceiptDeliveryRecord] = useState<WhatsAppDeliveryDto | null>(null);
  const [receiptLaunchUrl, setReceiptLaunchUrl] = useState<string | null>(null);
  const [receiptDeliveryError, setReceiptDeliveryError] = useState<string | null>(null);

  const currency = catalog?.company.currencySymbol || companyProfile.currency || 'K';
  const countryContext = useMemo(
    () => resolveCountryContextFromProfile(companyProfile),
    [companyProfile]
  );

  const loadCatalog = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await smartOpsApi.getPosCatalog();
      setCatalog(data);
      setTaxRate(String(data.company.defaultTaxRate ?? 16));
      if (data.depositAccounts?.length) {
        setDepositAccountId(prev => prev || String(data.depositAccounts[0].id));
      }
      if (data.posSettings?.defaultWalkInName) {
        setWalkInName(prev =>
          prev === 'Walk-In Cash Customer' || !prev.trim()
            ? data.posSettings!.defaultWalkInName
            : prev
        );
      }
      if (typeof data.posSettings?.defaultSendWhatsAppReceipt === 'boolean') {
        setSendWhatsAppReceipt(data.posSettings.defaultSendWhatsAppReceipt);
      }
      if (data.acceptedMethods) {
        const am = data.acceptedMethods;
        const allowSplit = data.posSettings?.allowSplitPayments ?? true;
        const allowedMap: Record<TenderMode, boolean> = {
          cash: am.cash !== false,
          mobile_money: am.mobile_money !== false,
          card: am.card !== false,
          bank_transfer: am.bank_transfer !== false,
          on_account: am.on_account !== false,
          split: allowSplit,
        };
        setTenderMode(prev => {
          if (allowedMap[prev]) return prev;
          const fallback = (Object.keys(allowedMap) as TenderMode[]).find(k => allowedMap[k]);
          return fallback || 'cash';
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load POS catalog');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isPosModalOpen) {
      setCompletedOrder(null);
      setPaymentModalOpen(false);
      setConfirmVoidId(null);
      setSplitTenders([]);
      void loadCatalog();
    }
  }, [isPosModalOpen]);

  useEffect(() => {
    if (!isPosModalOpen) return;
    const onUpdated = () => {
      void loadCatalog();
    };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [isPosModalOpen]);

  // Live debounced POS preview calculation from backend
  useEffect(() => {
    if (!isPosModalOpen || cart.length === 0) {
      setPreview(null);
      return;
    }
    const timer = window.setTimeout(async () => {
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
          promoCode: promoCode.trim() || undefined,
          referralCode: referralCode.trim() || undefined,
          taxRate: Number(taxRate) || 0,
          isTaxExempt,
        });
        setPreview(res);
      } catch {
        const gross = cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
        const taxable = isTaxExempt
          ? 0
          : cart.reduce((s, l) => s + (l.isTaxable ? l.quantity * l.unitPrice : 0), 0);
        const tax = Math.round(taxable * ((Number(taxRate) || 0) / 100) * 100) / 100;
        setPreview({
          grossSubtotal: gross,
          promoApplied: null,
          promoDiscount: 0,
          referralApplied: null,
          referralDiscount: 0,
          totalDiscount: 0,
          netSubtotal: gross,
          taxAmount: tax,
          total: gross + tax,
        });
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [isPosModalOpen, cart, customerId, promoCode, referralCode, taxRate, isTaxExempt]);

  const categoryCounts = useMemo(() => {
    const items = catalog?.items ?? [];
    return {
      all: items.length,
      printing_service: items.filter(i => i.itemType === 'printing_service').length,
      printed_product: items.filter(i => i.itemType === 'printed_product').length,
      stationery: items.filter(i => i.itemType === 'stationery').length,
    };
  }, [catalog]);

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
    if (!catalog) return [];
    const q = searchQuery.toLowerCase().trim();
    return catalog.items.filter(item => {
      if (
        catalogTab !== 'all' &&
        catalogTab !== 'orders' &&
        catalogTab !== 'reports' &&
        item.itemType !== catalogTab
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.variants.some(v => v.variantName.toLowerCase().includes(q))
      );
    });
  }, [catalog, catalogTab, searchQuery]);

  const showPosPictures = shouldShowItemPictures(catalog?.posSettings, 'pos');
  const posPictureLayout = resolvePosPictureLayout(catalog?.posSettings);
  const showMissingPicturePlaceholder = Boolean(catalog?.posSettings?.showMissingPicturePlaceholder);
  const showPicturesInVariantPicker = catalog?.posSettings?.showPicturesInPosVariantPicker !== false;

  const addItemToCart = (
    item: ApiPosCatalog['items'][number],
    variant?: ApiPosCatalog['items'][number]['variants'][number]
  ) => {
    const key = variant ? `item-${item.id}-var-${variant.id}` : `item-${item.id}`;
    const desc = variant ? `${item.name} (${variant.variantName})` : item.name;
    const price = variant ? variant.salesPrice : item.salesPrice;
    const sku = variant ? variant.sku || item.sku : item.sku;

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
          imageUrl: item.imageUrl,
          itemType: item.itemType,
          quantity: 1,
          unitPrice: price,
          isTaxable: item.isTaxable,
        },
      ];
    });
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const q = searchQuery.trim().toLowerCase();
    if (!q || !catalog) return;
    const exactMatch = catalog.items.find(
      item =>
        item.sku.toLowerCase() === q ||
        (item.barcode && item.barcode.toLowerCase() === q) ||
        item.variants.some(v => v.sku.toLowerCase() === q)
    );
    if (exactMatch) {
      e.preventDefault();
      const matchedVariant = exactMatch.variants.find(v => v.sku.toLowerCase() === q);
      if (matchedVariant) addItemToCart(exactMatch, matchedVariant);
      else if (exactMatch.variants.length > 0) setVariantPickerItem(exactMatch);
      else addItemToCart(exactMatch);
      setSearchQuery('');
    }
  };

  const handleAddCustomLine = (e: React.FormEvent) => {
    e.preventDefault();
    const price = Number(customPrice);
    const qty = Number(customQty) || 1;
    if (!customDesc.trim() || !(price >= 0)) return;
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
        description: `${jobLabel} — ${draft.title} (${draft.pages} pp × ${draft.copies} copies, ${
          draft.printSide
        } · ${draft.estimate.sheetsUsed.toLocaleString()} sheets)`,
        sku: 'PRINT-JOB',
        quantity: 1,
        unitPrice: draft.estimate.sellingPriceTotal,
        isTaxable: true,
        quickPrint: draft,
      },
    ]);
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart(prev =>
      prev
        .map(l => (l.key === key ? { ...l, quantity: Math.max(0, l.quantity + delta) } : l))
        .filter(l => l.quantity > 0)
    );
  };

  const updateCartPrice = (key: string, nextPrice: number) => {
    setCart(prev =>
      prev.map(l =>
        l.key === key ? { ...l, unitPrice: Math.max(0, nextPrice), manualOverride: true } : l
      )
    );
  };

  const handleSelectCustomer = (cid: string) => {
    setCustomerId(cid);
    const found = catalog?.customers.find(c => String(c.id) === cid);
    if (found) {
      setIsTaxExempt(Boolean(found.isTaxExempt));
    }
  };

  const localGross = cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const localTaxable = isTaxExempt
    ? 0
    : cart.reduce((s, l) => s + (l.isTaxable ? l.quantity * l.unitPrice : 0), 0);
  const localTax = Math.round(localTaxable * ((Number(taxRate) || 0) / 100) * 100) / 100;

  const totalsForModal: PosPreviewTotals = {
    grossSubtotal: preview?.grossSubtotal ?? localGross,
    promoId: preview?.promoApplied?.id ?? null,
    promoCode: preview?.promoApplied?.code ?? null,
    promoDiscount: preview?.promoDiscount ?? 0,
    referralDiscount: preview?.referralDiscount ?? 0,
    totalDiscount: preview?.totalDiscount ?? 0,
    netSubtotal: preview?.netSubtotal ?? localGross,
    taxRate: isTaxExempt ? 0 : Number(taxRate) || 0,
    taxAmount: preview?.taxAmount ?? localTax,
    total: preview?.total ?? localGross + localTax,
    warnings: [],
    referralInfo: preview?.referralApplied
      ? {
          referrerName: preview.referralApplied.referrerName,
          code: preview.referralApplied.code,
        }
      : null,
  };

  const totalDue = totalsForModal.total;
  const parsedTendered = Number(amountTendered) || 0;
  const splitSum = splitTenders.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const splitRemaining = Math.round((totalDue - splitSum) * 100) / 100;

  const handleOpenPaymentModal = () => {
    if (cart.length === 0) return;
    setError(null);
    setNow(new Date());
    setPaymentModalOpen(true);
  };

  const handleCheckout = async () => {
    if (cart.length === 0) return;
    if (tenderMode === 'split') {
      if (splitTenders.some(t => (Number(t.amount) || 0) > 0 && !t.depositAccountId)) {
        triggerShortcutNotice('Select a Payment Method for every split tender leg', 'warning');
        return;
      }
      if (Math.abs(splitRemaining) > 0.01) {
        triggerShortcutNotice('Split tender legs must equal the exact total due', 'warning');
        return;
      }
    }
    if (tenderMode === 'cash' && amountTendered && parsedTendered < totalDue) {
      triggerShortcutNotice('Cash tendered is less than total due', 'warning');
      return;
    }

    setSubmitting(true);
    setError(null);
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
        promoCode: promoCode.trim() || undefined,
        referralCode: referralCode.trim() || undefined,
        taxRate: Number(taxRate) || 0,
        isTaxExempt,
        tenderMode,
        depositAccountId: depositAccountId ? Number(depositAccountId) : undefined,
        amountTendered: tenderMode === 'cash' ? Number(amountTendered) || totalDue : totalDue,
        referenceNumber: paymentRef.trim() || undefined,
        tenders:
          tenderMode === 'split'
            ? splitTenders.map(t => ({
                tenderMethod: t.tenderMethod,
                depositAccountId: t.depositAccountId ? Number(t.depositAccountId) : undefined,
                amount: Number(t.amount) || 0,
                referenceNumber: t.referenceNumber.trim() || undefined,
              }))
            : undefined,
        sendWhatsAppReceipt,
        notes: notes.trim() || undefined,
        idempotencyKey: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      };

      const order = await smartOpsApi.checkoutPos(payload);

      for (const jobId of postedJobs) {
        try {
          await printingApi.linkJobInvoice(jobId, order.invoiceId);
        } catch (linkErr: any) {
          setError(
            `Sale ${order.receiptNumber} posted, but print job #${jobId} could not be linked: ${
              linkErr?.message || 'unknown error'
            }`
          );
        }
      }

      const paidNow = new Date();
      setPaymentTimeLabel(`${paidNow.toLocaleDateString('en-GB')} ${formatPosTimeLabel(paidNow)}`);
      setPaymentModalOpen(false);
      setCompletedOrder(order);
      setReceiptPhoneInput(order.customerPhone || '');
      setReceiptDeliveryState(null);
      setReceiptDeliveryRecord(null);
      setReceiptLaunchUrl(null);
      setReceiptDeliveryError(null);
      triggerShortcutNotice(
        `POS Sale ${order.receiptNumber} posted to GL (JE #${order.journalTxnId})`,
        'success'
      );
      await loadCatalog();
    } catch (err: any) {
      const suffix = postedJobs.length
        ? ` Print jobs #${postedJobs.join(', #')} were posted to production WIP and still need billing.`
        : '';
      setError((err?.message || 'POS checkout failed') + suffix);
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartNewSale = () => {
    setCart([]);
    setPromoCode('');
    setReferralCode('');
    setSplitTenders([]);
    setAmountTendered('');
    setPaymentRef('');
    setNotes('');
    setPaymentModalOpen(false);
    setCompletedOrder(null);
    setReceiptPhoneInput('');
    setReceiptDeliveryState(null);
    setReceiptDeliveryRecord(null);
    setReceiptLaunchUrl(null);
    setReceiptDeliveryError(null);
    setMobilePane('catalog');
  };

  const resolveCashierName = (order: ApiPosCatalog['recentOrders'][number]) =>
    order.cashierName?.trim() ||
    authUser?.displayName?.trim() ||
    authUser?.username?.trim() ||
    undefined;

  const receiptItemsFor = (order: ApiPosCatalog['recentOrders'][number]) =>
    order.lines?.length
      ? order.lines.map(l => ({ desc: l.desc, qty: l.qty, price: l.price, total: l.total }))
      : [
          {
            desc: `POS Counter Sale (${order.invoiceNumber})`,
            qty: 1,
            price: order.netSubtotal,
            total: order.netSubtotal,
          },
        ];

  const handlePrintOrderReceipt = (order: ApiPosCatalog['recentOrders'][number]) => {
    const receiptItems = receiptItemsFor(order);
    const tenderSummary = order.tenders
      .map(t => `${t.tenderMethod} ${formatCurrency(t.amount, currency)}`)
      .join(', ');
    openDocumentPreview({
      kind: 'sales_receipt',
      id: order.invoiceId,
      backendId: order.invoiceId,
      title: `POS Sales Receipt`,
      documentNumber: order.receiptNumber,
      status: order.status,
      documentDate: order.orderDate,
      currencyCode: catalog?.company.baseCurrency || 'MWK',
      company: {
        name: companyProfile.name || catalog?.company.name || 'Printing House',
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
        cashierName: resolveCashierName(order),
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

  const handleVoidOrder = async (orderId: number) => {
    try {
      await smartOpsApi.voidPosOrder(orderId, 'POS register void');
      setConfirmVoidId(null);
      triggerShortcutNotice('POS order voided & GL journal / inventory reversed', 'warning');
      await loadCatalog();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to void POS order', 'error');
    }
  };

  const handleSendReceiptViaWhatsApp = async (
    order: ApiPosCatalog['recentOrders'][number],
    overridePhone?: string
  ) => {
    if (receiptDeliveryBusy) return;
    const rawPhone = (overridePhone ?? order.customerPhone ?? '').trim();
    const check = normalizePhoneToInternational(rawPhone, countryContext);
    if (!check.ok) {
      setReceiptDeliveryError(check.reason);
      triggerShortcutNotice(check.reason, 'error');
      return;
    }

    setReceiptDeliveryBusy(true);
    setReceiptDeliveryError(null);
    try {
      const message =
        `Thank you ${order.customerName} for shopping at ${companyProfile.name || 'Prime Printing'}! ` +
        `Receipt ${order.receiptNumber} · Total: ${formatCurrency(order.total, currency)}` +
        (order.totalDiscount > 0 ? ` (Saved ${formatCurrency(order.totalDiscount, currency)})` : '') +
        '.';

      const result = await deliverViaWhatsApp({
        sourceModule: 'pos_receipt',
        documentKind: 'pos_receipt',
        documentId: order.id,
        documentNumber: order.receiptNumber,
        customerId: order.customerId ?? undefined,
        recipientName: order.customerName,
        recipientPhone: check.e164,
        countryContext,
        message,
        allowSecureLinkFallback: true,
        resolveAttachmentFile: async () =>
          generatePdfFileFromPrimeDoc({
            type: 'POS_RECEIPT',
            fileName: `${order.receiptNumber}.pdf`,
            companyName: companyProfile.name || catalog?.company.name || 'Prime Printing',
            data: {
              number: order.receiptNumber,
              receiptNumber: order.receiptNumber,
              date: order.orderDate,
              clientName: order.customerName,
              customerName: order.customerName,
              cashierName: resolveCashierName(order),
              company: {
                name: companyProfile.name || catalog?.company.name || 'Printing House',
                legalName: companyProfile.legalName,
                ein: companyProfile.ein,
                currency,
                address: companyProfile.address,
                cityStateZip: companyProfile.cityStateZip,
                phone: companyProfile.phone,
                email: companyProfile.email,
              },
              phone: check.e164,
              currency: catalog?.company.baseCurrency || 'MWK',
              paymentMethod:
                order.tenderMode === 'split'
                  ? 'Split Tender'
                  : order.tenders[0]?.tenderMethod || order.tenderMode || 'Cash',
              amountTendered: order.amountTendered ?? order.total,
              changeGiven: order.changeDue ?? 0,
              subtotal: order.netSubtotal,
              discount: order.totalDiscount ?? 0,
              taxAmount: order.taxAmount,
              totalAmount: order.total,
              total: order.total,
              items: receiptItemsFor(order),
            } as any,
          }),
      });

      setReceiptDeliveryState(result.state);
      if (result.delivery) setReceiptDeliveryRecord(result.delivery);
      if (result.whatsappUrl) setReceiptLaunchUrl(result.whatsappUrl);

      if (!result.ok) {
        setReceiptDeliveryError(result.errorMessage || 'Unable to launch WhatsApp');
        triggerShortcutNotice(result.errorMessage || 'Unable to launch WhatsApp', 'error');
        return;
      }
      triggerShortcutNotice('WhatsApp opened with receipt details — confirm once sent.');
    } catch (err: any) {
      setReceiptDeliveryState('failed');
      setReceiptDeliveryError(err?.message || 'Receipt dispatch failed');
      triggerShortcutNotice(err?.message || 'Receipt dispatch failed', 'error');
    } finally {
      setReceiptDeliveryBusy(false);
    }
  };

  const handleConfirmPosSent = async () => {
    if (!receiptDeliveryRecord || receiptDeliveryBusy) return;
    setReceiptDeliveryBusy(true);
    try {
      const confirmed = await confirmWhatsAppSent(receiptDeliveryRecord);
      setReceiptDeliveryRecord(confirmed);
      setReceiptDeliveryState('user_confirmed_sent');
      triggerShortcutNotice(`Receipt ${completedOrder?.receiptNumber || ''} confirmed sent`);
    } catch (err: any) {
      setReceiptDeliveryError(err?.message || 'Failed to confirm sent');
    } finally {
      setReceiptDeliveryBusy(false);
    }
  };

  const handleCancelPosSend = async () => {
    if (!receiptDeliveryRecord || receiptDeliveryBusy) return;
    setReceiptDeliveryBusy(true);
    try {
      const cancelled = await markWhatsAppCancelled(receiptDeliveryRecord);
      setReceiptDeliveryRecord(cancelled);
      setReceiptDeliveryState('cancelled');
      triggerShortcutNotice('Receipt sending cancelled', 'info');
    } catch (err: any) {
      setReceiptDeliveryError(err?.message || 'Failed to cancel');
    } finally {
      setReceiptDeliveryBusy(false);
    }
  };

  const selectedCustomer = useMemo(
    () => catalog?.customers.find(c => String(c.id) === String(customerId)) ?? null,
    [catalog, customerId]
  );

  const activeCustomerLabel = selectedCustomer
    ? selectedCustomer.companyName
    : walkInName.trim() || 'Walk-In Cash Customer';

  const cashierDisplay =
    authUser?.displayName?.trim() || authUser?.username?.trim() || 'Cashier';

  const itemPriceLabel = (item: ApiPosCatalog['items'][number]) => {
    const hasVariants = item.variants.length > 0;
    const variantPrices = item.variants
      .map(v => Number(v.salesPrice))
      .filter(n => Number.isFinite(n) && n > 0);
    const fromPrice = variantPrices.length > 0 ? Math.min(...variantPrices) : item.salesPrice;
    return hasVariants ? (
      <span className="inline-flex items-center gap-1">
        <span>From {formatCurrency(fromPrice, currency)}</span>
        <ChevronDown className="h-3 w-3" aria-hidden="true" />
      </span>
    ) : (
      formatCurrency(item.salesPrice, currency)
    );
  };

  const sectionHeading =
    catalogTab === 'orders'
      ? 'Recent Receipts'
      : catalogTab === 'reports'
      ? 'POS Reports'
      : catalogTab === 'printing_service'
      ? 'Printing Services'
      : catalogTab === 'printed_product'
      ? 'Printed Products'
      : catalogTab === 'stationery'
      ? 'Stationery'
      : 'All Items Menu';

  const totalQty = cart.reduce((s, l) => s + l.quantity, 0);

  const isMethodAllowed = (mode: TenderMode) =>
    mode === 'split'
      ? catalog?.posSettings?.allowSplitPayments ?? true
      : catalog?.acceptedMethods
      ? catalog.acceptedMethods[mode] !== false
      : true;

  const categoryCards: Array<{
    id: 'all' | 'printing_service' | 'printed_product' | 'stationery';
    label: string;
    subtitle: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    {
      id: 'all',
      label: 'All Items',
      subtitle: `${categoryCounts.all} ${categoryCounts.all === 1 ? 'item' : 'items'}`,
      icon: LayoutGrid,
    },
    {
      id: 'printing_service',
      label: 'Printing',
      subtitle: `${categoryCounts.printing_service} ${categoryCounts.printing_service === 1 ? 'service' : 'services'}`,
      icon: Printer,
    },
    {
      id: 'printed_product',
      label: 'Printed Products',
      subtitle: `${categoryCounts.printed_product} ${categoryCounts.printed_product === 1 ? 'item' : 'items'}`,
      icon: BookOpen,
    },
    {
      id: 'stationery',
      label: 'Stationery',
      subtitle: `${categoryCounts.stationery} in catalog`,
      icon: PencilLine,
    },
  ];

  return (
    <>
      <ModalShell
        open={isPosModalOpen}
        onClose={() => setIsPosModalOpen(false)}
        size="5xl"
        titleId="pos-modal-title"
        beforeClose={() => !paymentModalOpen && !completedOrder && !variantPickerItem}
        className="min-[600px]:!h-[92vh] min-[600px]:!max-w-[1360px]"
      >
        <h2 id="pos-modal-title" className="sr-only">
          Point of Sale
        </h2>

        <div className="flex min-h-0 flex-1 overflow-hidden bg-paper-subtle text-ink">
          {/* Desktop Slim Icon Rail */}
          <aside
            aria-label="POS quick navigation"
            className="hidden w-[58px] shrink-0 flex-col items-center justify-between border-r border-hairline bg-paper py-3.5 lg:flex"
          >
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => setCatalogTab('all')}
                title="Catalog & Sales"
                aria-label="Catalog & Sales"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  catalogTab !== 'orders' && catalogTab !== 'reports'
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                    : 'text-ink-3 hover:bg-paper-subtle hover:text-ink-heading'
                }`}
              >
                <Printer className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => setCatalogTab(prev => (prev === 'reports' ? 'all' : 'reports'))}
                title="Reports"
                aria-label="Reports"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  catalogTab === 'reports'
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                    : 'text-ink-3 hover:bg-paper-subtle hover:text-ink-heading'
                }`}
              >
                <BarChart3 className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => setCatalogTab(prev => (prev === 'orders' ? 'all' : 'orders'))}
                title="Receipts History"
                aria-label="Receipts History"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  catalogTab === 'orders'
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                    : 'text-ink-3 hover:bg-paper-subtle hover:text-ink-heading'
                }`}
              >
                <ReceiptText className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => setShowQuickPrint(true)}
                title="Quick copy / print"
                aria-label="Quick copy / print"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-gold-600 transition hover:bg-gold-100/70 dark:text-gold-300 dark:hover:bg-gold-500/15"
              >
                <Sparkles className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => setShowCustomForm(v => !v)}
                title="Add custom line"
                aria-label="Add custom line"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  showCustomForm
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                    : 'text-ink-3 hover:bg-paper-subtle hover:text-ink-heading'
                }`}
              >
                <PlusSquare className="h-5 w-5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setIsPosModalOpen(false)}
              title="Back to ERP"
              aria-label="Back to ERP"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-ink-3 transition hover:bg-paper-subtle hover:text-ink-heading"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          </aside>

          {/* Main Split Workspace: Catalog + Invoice */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Compact Mobile / Tablet Pane Toggle */}
            {isCompactPos && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline bg-paper px-3.5 py-2.5">
                <div className="flex flex-1 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMobilePane('catalog')}
                    aria-pressed={mobilePane === 'catalog'}
                    className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                      mobilePane === 'catalog'
                        ? 'bg-brand-600 text-white shadow-xs'
                        : 'bg-paper-subtle text-ink-2 ring-1 ring-hairline'
                    }`}
                  >
                    Catalog ({cart.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobilePane('checkout')}
                    aria-pressed={mobilePane === 'checkout'}
                    className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold tabular-nums transition ${
                      mobilePane === 'checkout'
                        ? 'bg-brand-600 text-white shadow-xs'
                        : 'bg-paper-subtle text-ink-2 ring-1 ring-hairline'
                    }`}
                  >
                    Invoice · {formatCurrency(totalDue, currency)}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setIsPosModalOpen(false)}
                  aria-label="Close Point of Sale"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-hairline text-ink-3 hover:bg-paper-subtle hover:text-ink-heading"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* LEFT / CENTER CATALOG WORKSPACE */}
              {(!isCompactPos || mobilePane === 'catalog') && (
                <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  {/* Top Bar: Search + Online + Cashier */}
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 pb-3 pt-4 sm:px-6">
                    <div className="flex h-10 min-w-[200px] max-w-[440px] flex-1 items-center rounded-xl border border-hairline bg-paper px-3.5 transition focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-500/15">
                      <Search className="mr-2.5 h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
                      <input
                        ref={searchInputRef}
                        type="text"
                        aria-label="Scan or search items"
                        placeholder="Search item, service or SKU"
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        onKeyDown={handleSearchKeyDown}
                        className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-4"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          aria-label="Clear search"
                          className="ml-1.5 text-ink-4 hover:text-ink-heading"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-4">
                      <OnlineStatusBanner compact />
                      <div className="hidden text-right leading-tight sm:block">
                        <div className="text-xs font-semibold text-ink-heading">
                          {cashierDisplay}
                        </div>
                        <div className="text-[11px] text-ink-3">
                          Point of Sale · {dateLabel}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Scrollable Main Area: Categories + Actions + Grid / Orders / Reports */}
                  <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 sm:px-6">
                    {/* Row 1: Category Cards */}
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      {categoryCards.map(card => {
                        const Icon = card.icon;
                        const active = catalogTab === card.id;
                        return (
                          <button
                            key={card.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setCatalogTab(card.id)}
                            className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition ${
                              active
                                ? 'border-brand-600 bg-brand-600 text-white shadow-sm'
                                : 'border-hairline bg-paper text-ink-heading hover:border-brand-300 dark:hover:border-brand-500/40'
                            }`}
                          >
                            <span
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                                active
                                  ? 'bg-white text-brand-700'
                                  : 'bg-paper-subtle text-ink-2'
                              }`}
                            >
                              <Icon className="h-4 w-4" aria-hidden="true" />
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-xs font-semibold">
                                {card.label}
                              </span>
                              <span
                                className={`block truncate text-[11px] tabular-nums ${
                                  active ? 'text-white/80' : 'text-ink-3'
                                }`}
                              >
                                {card.subtitle}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Row 2: Real Quick Actions */}
                    <div className="mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      <button
                        type="button"
                        onClick={() => setShowQuickPrint(true)}
                        className="flex items-center gap-3 rounded-xl border border-hairline bg-paper px-3.5 py-2.5 text-left transition hover:border-gold-300 dark:hover:border-gold-500/40"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gold-100/80 text-gold-600 dark:bg-gold-500/15 dark:text-gold-300">
                          <Sparkles className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-ink-heading">
                            Quick Print
                          </span>
                          <span className="block truncate text-[11px] text-ink-3">
                            Cost a print job
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowCustomForm(v => !v)}
                        aria-expanded={showCustomForm}
                        className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                          showCustomForm
                            ? 'border-brand-500 bg-brand-50/70 dark:bg-brand-500/15'
                            : 'border-hairline bg-paper hover:border-brand-300'
                        }`}
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-subtle text-ink-2">
                          <PlusSquare className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-ink-heading">
                            Custom Line
                          </span>
                          <span className="block truncate text-[11px] text-ink-3">
                            Add a line
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-pressed={catalogTab === 'orders'}
                        onClick={() => setCatalogTab(prev => (prev === 'orders' ? 'all' : 'orders'))}
                        className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                          catalogTab === 'orders'
                            ? 'border-brand-600 bg-brand-50/80 dark:bg-brand-500/15'
                            : 'border-hairline bg-paper hover:border-brand-300'
                        }`}
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-subtle text-ink-2">
                          <ReceiptText className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-ink-heading">
                            Receipts ({catalog?.recentOrders.length || 0})
                          </span>
                          <span className="block truncate text-[11px] text-ink-3">
                            Sales history
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-pressed={catalogTab === 'reports'}
                        onClick={() => setCatalogTab(prev => (prev === 'reports' ? 'all' : 'reports'))}
                        className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                          catalogTab === 'reports'
                            ? 'border-brand-600 bg-brand-50/80 dark:bg-brand-500/15'
                            : 'border-hairline bg-paper hover:border-brand-300'
                        }`}
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-subtle text-ink-2">
                          <BarChart3 className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-ink-heading">
                            Reports
                          </span>
                          <span className="block truncate text-[11px] text-ink-3">
                            X &amp; Z summary
                          </span>
                        </span>
                      </button>
                    </div>

                    {/* Inline Custom Line Form */}
                    {showCustomForm && (
                      <form
                        onSubmit={handleAddCustomLine}
                        className="mt-3 grid grid-cols-1 gap-2 rounded-xl border border-brand-200 bg-paper p-3 sm:grid-cols-[1fr_84px_112px_auto] dark:border-brand-500/30"
                      >
                        <input
                          type="text"
                          className="app-input text-xs"
                          placeholder="Custom print or lamination description..."
                          value={customDesc}
                          onChange={e => setCustomDesc(e.target.value)}
                          required
                        />
                        <input
                          type="number"
                          min="1"
                          className="app-input app-input-mono text-right text-xs"
                          placeholder="Qty"
                          value={customQty}
                          onChange={e => setCustomQty(e.target.value)}
                          required
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className="app-input app-input-mono text-right text-xs"
                          placeholder={`Price (${currency})`}
                          value={customPrice}
                          onChange={e => setCustomPrice(e.target.value)}
                          required
                        />
                        <button type="submit" className="btn btn-primary btn-sm whitespace-nowrap">
                          Add Line
                        </button>
                      </form>
                    )}

                    {/* Section Title */}
                    <div className="mb-3 mt-5 flex items-center justify-between gap-2">
                      <h3 className="text-base font-bold tracking-tight text-ink-heading">
                        {sectionHeading}
                      </h3>
                      {catalogTab !== 'orders' && catalogTab !== 'reports' && (
                        <span className="text-xs tabular-nums text-ink-3">
                          {filteredItems.length} {filteredItems.length === 1 ? 'item' : 'items'}
                        </span>
                      )}
                    </div>

                    {/* Active View Content */}
                    {loading && !catalog ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                        {Array.from({ length: 9 }).map((_, idx) => (
                          <div
                            key={idx}
                            className="skeleton h-[88px] rounded-xl border border-hairline"
                          />
                        ))}
                      </div>
                    ) : catalogTab === 'reports' ? (
                      <div className="rounded-2xl border border-hairline bg-paper p-4">
                        <PosReportsPanel compact initialTab="X" />
                      </div>
                    ) : catalogTab === 'orders' ? (
                      <div className="overflow-hidden rounded-2xl border border-hairline bg-paper">
                        {catalog?.recentOrders.length === 0 ? (
                          <div className="py-12 text-center text-sm text-ink-3">
                            No POS receipts recorded yet.
                          </div>
                        ) : (
                          <div className="divide-y divide-hairline">
                            {catalog?.recentOrders.map(ord => (
                              <div
                                key={ord.id}
                                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono font-semibold text-brand-700 dark:text-brand-300">
                                      {ord.receiptNumber}
                                    </span>
                                    <span className="truncate font-medium text-ink-heading">
                                      {ord.customerName}
                                    </span>
                                    <span className="text-[11px] font-medium uppercase text-ink-3">
                                      {ord.status}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-xs text-ink-3">
                                    {ord.orderDate} · {ord.tenders.map(t => t.tenderMethod).join(' + ')}
                                    {ord.journalTxnId ? ` · JE #${ord.journalTxnId}` : ''}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5">
                                  <span className="mr-1 font-mono text-sm font-bold tabular-nums text-ink-heading">
                                    {formatCurrency(ord.total, currency)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handlePrintOrderReceipt(ord)}
                                    className="btn btn-secondary btn-sm"
                                    title="Print receipt"
                                  >
                                    <Printer className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={receiptDeliveryBusy}
                                    onClick={() => void handleSendReceiptViaWhatsApp(ord)}
                                    className="btn btn-secondary btn-sm"
                                    title="Send via WhatsApp"
                                  >
                                    WA
                                  </button>
                                  {ord.status === 'completed' &&
                                    (confirmVoidId === ord.id ? (
                                      <button
                                        type="button"
                                        onClick={() => void handleVoidOrder(ord.id)}
                                        className="btn btn-danger btn-sm"
                                      >
                                        Confirm Void
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmVoidId(ord.id)}
                                        className="btn btn-secondary btn-sm text-rose-600 dark:text-rose-400"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        Void
                                      </button>
                                    ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : filteredItems.length === 0 ? (
                      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-hairline-strong bg-paper py-14 text-center">
                        <Package className="mb-2 h-8 w-8 text-ink-4" aria-hidden="true" />
                        <p className="text-sm font-semibold text-ink-heading">
                          No matching items found
                        </p>
                        <p className="mt-0.5 text-xs text-ink-3">
                          Try another category, clear your search, or add a custom line.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                          {filteredItems.map(item => {
                            const qtyInCart = cartQtyByItemId.get(item.id) || 0;
                            const hasCardPicture =
                              showPosPictures &&
                              (Boolean(item.imageUrl) || showMissingPicturePlaceholder);
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() =>
                                  item.variants.length > 0
                                    ? setVariantPickerItem(item)
                                    : addItemToCart(item)
                                }
                                aria-label={
                                  item.variants.length > 0
                                    ? `Select variant for ${item.name}`
                                    : `Add ${item.name} to ticket`
                                }
                                className={`group flex flex-col rounded-2xl border bg-paper p-3.5 text-left transition hover:border-brand-400 hover:shadow-xs focus-visible:outline-2 focus-visible:outline-brand-600 dark:hover:border-brand-400/70 ${
                                  qtyInCart > 0
                                    ? 'border-brand-600 ring-1 ring-brand-500/20'
                                    : 'border-hairline'
                                }`}
                              >
                                {hasCardPicture && posPictureLayout === 'card_banner' && (
                                  <ItemThumbnail
                                    src={item.imageUrl}
                                    alt={item.name}
                                    showPlaceholder={showMissingPicturePlaceholder}
                                    size="banner"
                                    className="mb-2.5 rounded-xl"
                                  />
                                )}
                                <div className="flex w-full items-center gap-3">
                                  {hasCardPicture && posPictureLayout !== 'card_banner' ? (
                                    <ItemThumbnail
                                      src={item.imageUrl}
                                      alt={item.name}
                                      showPlaceholder={showMissingPicturePlaceholder}
                                      size="md"
                                      className="rounded-xl"
                                    />
                                  ) : (
                                    <ItemTypeTile itemType={item.itemType} />
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-sm font-semibold text-ink-heading">
                                      {item.name}
                                    </div>
                                    <div className="mt-0.5 truncate text-[11px] text-ink-3">
                                      {item.availableQty !== null
                                        ? `${item.sku} · ${item.availableQty} in stock`
                                        : `${item.sku} · ${item.itemType.replace(/_/g, ' ')}`}
                                    </div>
                                    <div className="mt-1 flex items-center justify-between gap-2">
                                      <span className="text-sm font-bold tabular-nums text-ink-heading">
                                        {itemPriceLabel(item)}
                                      </span>
                                      {qtyInCart > 0 && (
                                        <span className="text-[11px] font-bold tabular-nums text-brand-700 dark:text-brand-300">
                                          ×{qtyInCart}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        <AiAssistPanel
                          context={`Customer: ${activeCustomerLabel} · Total due: ${formatCurrency(totalDue, currency)}`}
                          suggestions={[
                            'What is our cash position today?',
                            'Which items are low on stock?',
                            'Summarise today’s sales',
                          ]}
                        />
                      </div>
                    )}
                  </div>

                  {/* Mobile sticky footer shortcut to Invoice */}
                  {isCompactPos && cart.length > 0 && (
                    <div className="shrink-0 border-t border-hairline bg-paper px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => setMobilePane('checkout')}
                        className="btn btn-primary h-11 w-full justify-between rounded-xl"
                      >
                        <span>Review Invoice ({totalQty})</span>
                        <span className="font-mono font-bold tabular-nums">
                          {formatCurrency(totalDue, currency)}
                        </span>
                      </button>
                    </div>
                  )}
                </section>
              )}

              {/* RIGHT INVOICE PANEL */}
              {(!isCompactPos || mobilePane === 'checkout') && (
                <aside className="flex min-h-0 flex-1 flex-col border-l border-hairline bg-paper lg:w-[372px] lg:flex-none xl:w-[396px]">
                  {/* Invoice Header */}
                  <div className="flex shrink-0 items-center justify-between px-5 pb-3 pt-4">
                    <h2 className="text-lg font-bold tracking-tight text-ink-heading">
                      Invoice
                    </h2>
                    <div className="flex items-center gap-2">
                      {cart.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setCart([])}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Clear
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsPosModalOpen(false)}
                        aria-label="Close Point of Sale"
                        className="hidden h-8 w-8 items-center justify-center rounded-full bg-paper-subtle text-ink-3 transition hover:bg-paper-inset hover:text-ink-heading lg:inline-flex"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {/* Customer Selector */}
                  <div className="shrink-0 space-y-2 px-5 pb-3">
                    <div className="relative">
                      <select
                        id="pos-customer"
                        className="h-10 w-full appearance-none rounded-xl border border-hairline bg-paper pl-3.5 pr-9 text-xs font-medium text-ink-heading outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-brand-500/15"
                        aria-label="Customer account"
                        value={customerId}
                        onChange={e => handleSelectCustomer(e.target.value)}
                      >
                        <option value="">Walk-In Cash Customer</option>
                        {catalog?.customers.map(c => (
                          <option key={c.id} value={String(c.id)}>
                            {c.companyName} {c.phone ? `(${c.phone})` : ''}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3"
                        aria-hidden="true"
                      />
                    </div>
                    {!customerId && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowWalkInDetails(v => !v)}
                          className="text-[11px] font-medium text-ink-3 transition hover:text-brand-700 dark:hover:text-brand-300"
                        >
                          {showWalkInDetails ? 'Hide walk-in details' : '+ Walk-in name / WhatsApp phone'}
                        </button>
                        {showWalkInDetails && (
                          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <input
                              type="text"
                              className="app-input text-xs"
                              aria-label="Walk-in customer name"
                              placeholder="Walk-in name"
                              value={walkInName}
                              onChange={e => setWalkInName(e.target.value)}
                            />
                            <input
                              type="text"
                              className="app-input app-input-mono text-xs"
                              aria-label="Walk-in WhatsApp phone"
                              placeholder="+265..."
                              value={walkInPhone}
                              onChange={e => setWalkInPhone(e.target.value)}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Cart Table Header */}
                  <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_88px_76px] items-center gap-2 border-b border-hairline px-5 pb-2 text-[11px] font-medium text-ink-3">
                    <span>Item</span>
                    <span className="text-center">Qty</span>
                    <span className="text-right">Total</span>
                  </div>

                  {/* Scrollable Cart Items */}
                  <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2">
                    {cart.length === 0 ? (
                      <div className="flex h-full min-h-[160px] flex-col items-center justify-center text-center">
                        <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-xl bg-paper-subtle text-ink-4">
                          <ShoppingCart className="h-5 w-5" aria-hidden="true" />
                        </div>
                        <p className="text-sm font-semibold text-ink-heading">No items added</p>
                        <p className="mt-0.5 max-w-[200px] text-xs text-ink-3">
                          Select an item from the catalog or scan a barcode
                        </p>
                      </div>
                    ) : (
                      <div className="divide-y divide-hairline">
                        {cart.map((line, idx) => {
                          const pLine = preview?.lines?.[idx];
                          const rawPreviewLineTotal = Number(pLine?.lineTotal);
                          const lineTotal =
                            !line.quickPrint && !line.manualOverride && pLine && Number.isFinite(rawPreviewLineTotal)
                              ? rawPreviewLineTotal
                              : line.quantity * line.unitPrice;
                          return (
                            <div
                              key={line.key}
                              className="grid grid-cols-[minmax(0,1fr)_88px_76px] items-start gap-2 py-3 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-semibold text-ink-heading">
                                  {line.description}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-3">
                                  {line.quickPrint ? (
                                    <span className="tabular-nums">
                                      @{formatCurrency(line.unitPrice, currency)}
                                    </span>
                                  ) : (
                                    <label className="inline-flex items-center gap-0.5">
                                      <span>@</span>
                                      <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        aria-label={`Rate for ${line.description}`}
                                        value={line.unitPrice}
                                        onChange={e =>
                                          updateCartPrice(line.key, Number(e.target.value) || 0)
                                        }
                                        className="w-16 rounded border border-transparent bg-transparent px-1 py-0.5 font-mono text-[11px] tabular-nums text-ink-2 outline-none transition hover:border-hairline focus:border-brand-500 focus:bg-paper"
                                      />
                                    </label>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setCart(prev => prev.filter(x => x.key !== line.key))
                                    }
                                    aria-label={`Remove ${line.description}`}
                                    className="text-ink-4 transition hover:text-rose-600"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </div>
                                {pLine && !line.quickPrint && pLine.appliedDiscountPct > 0 && (
                                  <div className="mt-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                                    {pLine.appliedRuleName || pLine.appliedPriceSource.replace(/_/g, ' ')} (−{pLine.appliedDiscountPct}%)
                                  </div>
                                )}
                              </div>

                              <div className="flex justify-center pt-0.5">
                                {line.quickPrint ? (
                                  <span className="font-mono font-semibold tabular-nums text-ink-heading">
                                    {line.quantity}
                                  </span>
                                ) : (
                                  <div className="inline-flex items-center rounded-lg border border-hairline bg-paper-subtle">
                                    <button
                                      type="button"
                                      aria-label={`Decrease quantity for ${line.description}`}
                                      onClick={() => updateCartQty(line.key, -1)}
                                      className="px-1.5 py-1 text-ink-2 transition hover:text-ink-heading"
                                    >
                                      <Minus className="h-3 w-3" />
                                    </button>
                                    <span className="min-w-[22px] text-center font-mono font-semibold tabular-nums text-ink-heading">
                                      {line.quantity}
                                    </span>
                                    <button
                                      type="button"
                                      aria-label={`Increase quantity for ${line.description}`}
                                      onClick={() => updateCartQty(line.key, 1)}
                                      className="px-1.5 py-1 text-ink-2 transition hover:text-ink-heading"
                                    >
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  </div>
                                )}
                              </div>

                              <div className="pt-1 text-right font-semibold tabular-nums text-ink-heading">
                                {formatCurrency(lineTotal, currency)}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Payment Summary Card & CTA */}
                  <div className="shrink-0 space-y-3 border-t border-hairline bg-paper px-5 pb-5 pt-3.5">
                    {error && !paymentModalOpen && (
                      <div role="alert">
                        <InlineAlert tone="error" onDismiss={() => setError(null)}>
                          {error}
                        </InlineAlert>
                      </div>
                    )}

                    <div className="rounded-2xl border border-hairline bg-paper-subtle p-4">
                      <div className="mb-2.5 text-sm font-bold text-ink-heading">
                        Payment Summary
                      </div>
                      <div className="space-y-1.5 text-xs">
                        <div className="flex items-center justify-between text-ink-2">
                          <span>Sub Total</span>
                          <span className="font-semibold tabular-nums text-ink-heading">
                            {formatCurrency(totalsForModal.grossSubtotal, currency)}
                          </span>
                        </div>
                        {totalsForModal.totalDiscount > 0 && (
                          <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                            <span>Discount</span>
                            <span className="font-semibold tabular-nums">
                              −{formatCurrency(totalsForModal.totalDiscount, currency)}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between text-ink-2">
                          <span>Tax ({isTaxExempt ? 0 : taxRate}%)</span>
                          <span className="font-semibold tabular-nums text-ink-heading">
                            {formatCurrency(totalsForModal.taxAmount, currency)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between border-t border-hairline pt-2 text-sm font-bold text-ink-heading">
                          <span>Total due</span>
                          <span className="font-bold tabular-nums">
                            {formatCurrency(totalDue, currency)}
                          </span>
                        </div>
                      </div>

                      {/* Segmented Method Selector */}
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
                          const allowed = isMethodAllowed(opt.id);
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={!allowed}
                              aria-pressed={active}
                              onClick={() => setTenderMode(opt.id)}
                              className={`flex flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-2 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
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
                      disabled={cart.length === 0 || submitting}
                      onClick={handleOpenPaymentModal}
                      className="flex h-12 w-full items-center justify-center rounded-xl bg-brand-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      Complete Sale
                    </button>
                  </div>
                </aside>
              )}
            </div>
          </div>
        </div>
      </ModalShell>

      {/* Variant Picker Modal */}
      {variantPickerItem && (
        <ModalShell
          open
          onClose={() => setVariantPickerItem(null)}
          size="sm"
          titleId="pos-variant-picker-title"
          overlayZIndex={60}
          centered
          backdrop="dim"
        >
          <ModalHeader
            titleId="pos-variant-picker-title"
            title={`Choose variant — ${variantPickerItem.name}`}
            subtitle="Select a variant to add it to the ticket"
            icon={<ShoppingCart className="h-4 w-4" />}
            tone="brand"
            onClose={() => setVariantPickerItem(null)}
          />
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
            {showPosPictures &&
              showPicturesInVariantPicker &&
              (Boolean(variantPickerItem.imageUrl) || showMissingPicturePlaceholder) && (
                <div className="mb-1 flex items-center gap-3 rounded-xl border border-hairline bg-paper-subtle p-2.5">
                  <ItemThumbnail
                    src={variantPickerItem.imageUrl}
                    alt={variantPickerItem.name}
                    showPlaceholder={showMissingPicturePlaceholder}
                    size="md"
                  />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-ink-heading">
                      {variantPickerItem.name}
                    </div>
                    <div className="truncate font-mono text-2xs text-ink-3">
                      {variantPickerItem.sku}
                    </div>
                  </div>
                </div>
              )}
            {variantPickerItem.variants.map(v => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  addItemToCart(variantPickerItem, v);
                  setVariantPickerItem(null);
                }}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-hairline px-3.5 py-3 text-left transition hover:border-brand-500 hover:bg-brand-50/60 focus-visible:outline-2 focus-visible:outline-brand-600 dark:hover:border-brand-400 dark:hover:bg-brand-500/10"
                aria-label={`Add variant ${v.variantName} to ticket`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-ink-heading">
                    {v.variantName}
                  </span>
                  <span className="block truncate font-mono text-2xs text-ink-3">
                    {v.sku}
                    {v.onHand ? ` · ${v.onHand} in stock` : ''}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-brand-700 dark:text-brand-300">
                  {formatCurrency(v.salesPrice, currency)}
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

      {/* Payment Modal (Ref 2) */}
      <PosPaymentModal
        open={isPosModalOpen && paymentModalOpen}
        onClose={() => setPaymentModalOpen(false)}
        currency={currency}
        catalog={catalog}
        cart={cart}
        totals={totalsForModal}
        customerName={activeCustomerLabel}
        customerSubtitle={
          selectedCustomer
            ? `Customer Account${selectedCustomer.isTaxExempt ? ' · Tax Exempt' : ''}`
            : 'Walk-In Counter Sale'
        }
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
        referenceNumber={paymentRef}
        setReferenceNumber={setPaymentRef}
        splitTenders={splitTenders}
        setSplitTenders={setSplitTenders}
        promoCode={promoCode}
        setPromoCode={setPromoCode}
        referralCode={referralCode}
        setReferralCode={setReferralCode}
        promoApplied={preview?.promoApplied ?? null}
        referralApplied={preview?.referralApplied ?? null}
        notes={notes}
        onNotesChange={setNotes}
        sendWhatsAppReceipt={sendWhatsAppReceipt}
        onSendWhatsAppReceiptChange={setSendWhatsAppReceipt}
        submitting={submitting}
        error={error}
        onPayNow={() => void handleCheckout()}
      />

      {/* Payment Success Modal (Ref 3) */}
      <PosPaymentSuccessModal
        open={isPosModalOpen && Boolean(completedOrder)}
        order={completedOrder}
        currency={currency}
        paymentTimeLabel={paymentTimeLabel}
        onNewOrder={handleStartNewSale}
        onPrintReceipt={handlePrintOrderReceipt}
        whatsappPhone={receiptPhoneInput}
        onWhatsappPhoneChange={val => {
          setReceiptPhoneInput(val);
          setReceiptDeliveryError(null);
        }}
        onSendWhatsApp={(order, phone) => void handleSendReceiptViaWhatsApp(order, phone)}
        whatsappBusy={receiptDeliveryBusy}
        whatsappError={receiptDeliveryError}
        whatsappState={receiptDeliveryState}
        whatsappLaunchUrl={receiptLaunchUrl}
        onConfirmWhatsAppSent={() => void handleConfirmPosSent()}
        onCancelWhatsApp={() => void handleCancelPosSend()}
        onOpenWhatsAppUrl={openWhatsAppConversation}
      />

      <QuickPrintJobModal
        open={isPosModalOpen && showQuickPrint}
        onClose={() => setShowQuickPrint(false)}
        onAdd={addQuickPrintJob}
        targetLabel="this ticket"
      />
    </>
  );
};
