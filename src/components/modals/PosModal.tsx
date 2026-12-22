import React, { useEffect, useMemo, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import {
  BarChart3,
  ChevronDown,
  ExternalLink,
  MessageCircle,
  Minus,
  Phone,
  Plus,
  Printer,
  RotateCcw,
  ShoppingCart,
  Sparkles,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { ApiPosCatalog, smartOpsApi } from '../../services/smartOpsApi';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import { InlineAlert, ModalHeader, ModalShell } from '../common/ui';
import { ItemThumbnail } from '../inventory/ItemPictureField';
import { resolvePosPictureLayout, shouldShowItemPictures } from '../../shared/itemPicture';
import {
  FinancialAccountSelector,
  classifyFinancialAccountCategory,
} from '../common/FinancialAccountSelector';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { OnlineStatusBanner } from '../pos/OnlineStatusBanner';
import { PosReportsPanel } from '../pos/PosReportsPanel';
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

interface CartLine {
  key: string;
  itemId?: number;
  variantId?: number;
  description: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  isTaxable: boolean;
  manualOverride?: boolean;
  /** A desk print job: quantity and price are fixed by its costing preview. */
  quickPrint?: QuickPrintJobDraft;
}

type TenderMode = 'cash' | 'mobile_money' | 'card' | 'bank_transfer' | 'split' | 'on_account';
type TenderMethodLabel = 'Cash' | 'Mobile Money' | 'Card' | 'Bank Transfer';

interface SplitTenderRow {
  key: string;
  tenderMethod: TenderMethodLabel;
  depositAccountId: string;
  amount: string;
  referenceNumber: string;
}

function deriveTenderMethodFromAccount(
  accounts: ApiPosCatalog['depositAccounts'] | undefined,
  accountId: string
): TenderMethodLabel {
  const found = accounts?.find(a => String(a.id) === accountId);
  if (!found) return 'Cash';
  const cat = classifyFinancialAccountCategory({
    code: found.code,
    name: found.name,
    accountType: (found as any).accountType,
    detailType: found.detailType,
    bankKind: found.bankKind,
    accountCategory: (found as any).accountCategory,
  });
  if (cat === 'mobile_money') return 'Mobile Money';
  if (cat === 'clearing') return 'Card';
  if (cat === 'bank') return 'Bank Transfer';
  return 'Cash';
}

/** Micro-confetti for the premium sale-completed hero (mirrors the
 *  transaction-success modal treatment in modals.css). */
const POS_CONFETTI_SPECS: Array<{
  tx: number;
  ty: number;
  w: number;
  h: number;
  rot: number;
  delay: number;
  colorClass: string;
  round?: boolean;
}> = [
  { tx: -76, ty: -42, w: 6, h: 6, rot: -140, delay: 90, colorClass: 'bg-emerald-500', round: true },
  { tx: -52, ty: -64, w: 7, h: 3, rot: -210, delay: 110, colorClass: 'bg-brand-600' },
  { tx: -28, ty: -74, w: 5, h: 5, rot: 120, delay: 80, colorClass: 'bg-amber-400', round: true },
  { tx: 18, ty: -76, w: 5, h: 5, rot: 165, delay: 95, colorClass: 'bg-brand-500', round: true },
  { tx: 48, ty: -62, w: 7, h: 3, rot: 220, delay: 120, colorClass: 'bg-emerald-500' },
  { tx: 72, ty: -36, w: 6, h: 6, rot: 145, delay: 85, colorClass: 'bg-sky-400', round: true },
  { tx: -84, ty: -10, w: 7, h: 3, rot: -175, delay: 135, colorClass: 'bg-sky-400' },
  { tx: -64, ty: 24, w: 5, h: 5, rot: -110, delay: 150, colorClass: 'bg-brand-500', round: true },
  { tx: 70, ty: 16, w: 5, h: 5, rot: 135, delay: 145, colorClass: 'bg-emerald-400', round: true },
  { tx: 0, ty: -66, w: 4, h: 4, rot: 90, delay: 105, colorClass: 'bg-sky-500', round: true },
];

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

  // Catalog Browse / Orders History Tab
  const [catalogTab, setCatalogTab] = useState<'all' | 'printing_service' | 'printed_product' | 'stationery' | 'orders' | 'reports'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const { width } = useResponsiveHeader();
  const isCompactPos = width < 900;
  const isPhoneTicket = width < 768;
  const [mobilePane, setMobilePane] = useState<'catalog' | 'checkout'>('catalog');

  // Quick Photocopy / Print job capture
  const [showQuickPrint, setShowQuickPrint] = useState(false);

  // Custom Quick Item Form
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

  // Payment Method State
  const [tenderMode, setTenderMode] = useState<TenderMode>('cash');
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
      setConfirmVoidId(null);
      setSplitTenders([]);
      loadCatalog();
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
        // Fallback local estimate if user is mid-typing an invalid code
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
    }, 180);
    return () => window.clearTimeout(timer);
  }, [isPosModalOpen, cart, customerId, promoCode, referralCode, taxRate, isTaxExempt]);

  const filteredItems = useMemo(() => {
    if (!catalog) return [];
    const q = searchQuery.toLowerCase().trim();
    return catalog.items.filter(item => {
      if (catalogTab !== 'all' && catalogTab !== 'orders' && catalogTab !== 'reports' && item.itemType !== catalogTab) {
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
          quantity: 1,
          unitPrice: price,
          isTaxable: item.isTaxable,
        },
      ];
    });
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

  const totalDue = preview?.total ?? 0;
  const parsedTendered = Number(amountTendered) || 0;
  const cashChangeDue =
    tenderMode === 'cash' && parsedTendered > totalDue
      ? Math.round((parsedTendered - totalDue) * 100) / 100
      : 0;

  const initSplitMode = () => {
    setTenderMode('split');
    const half = Math.round((totalDue / 2) * 100) / 100;
    const rem = Math.round((totalDue - half) * 100) / 100;
    setSplitTenders([
      {
        key: `st-${Date.now()}-1`,
        tenderMethod: 'Cash',
        depositAccountId: '',
        amount: String(half),
        referenceNumber: '',
      },
      {
        key: `st-${Date.now()}-2`,
        tenderMethod: 'Mobile Money',
        depositAccountId: '',
        amount: String(rem),
        referenceNumber: '',
      },
    ]);
  };

  const splitSum = splitTenders.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const splitRemaining = Math.round((totalDue - splitSum) * 100) / 100;
  const hasValidPaymentSelection =
    tenderMode === 'split'
      ? splitTenders.length > 0 &&
        splitTenders.every(t => (Number(t.amount) || 0) <= 0 || Boolean(t.depositAccountId))
      : true;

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
      // Post every desk print job to production (material issue to WIP) before the
      // sale is finalised, so the ticket sells real cost and the stock movement
      // happens once, on the server.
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
    setCompletedOrder(null);
    setReceiptPhoneInput('');
    setReceiptDeliveryState(null);
    setReceiptDeliveryRecord(null);
    setReceiptLaunchUrl(null);
    setReceiptDeliveryError(null);
  };

  // Cashier printed on receipts: the user who posted the sale (from the
  // order record), falling back to the signed-in user reprinting it.
  const resolveCashierName = (order: ApiPosCatalog['recentOrders'][number]) =>
    order.cashierName?.trim() ||
    authUser?.displayName?.trim() ||
    authUser?.username?.trim() ||
    undefined;

  // Itemised receipt lines from the order record; legacy orders without
  // stored lines keep the single synthetic summary line.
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
        paymentMethod: order.tenderMode === 'split'
          ? 'Split Tender'
          : (order.tenders[0]?.tenderMethod || order.tenderMode || 'Cash'),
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

  const activeCustomerLabel = customerId
    ? catalog?.customers.find(c => String(c.id) === String(customerId))?.companyName || 'Selected customer'
    : walkInName.trim() || 'Walk-In Cash Customer';
  // Ledger-style plain figures for the "Subtotal …, tax …" subline (no symbol).
  const plainAmount = (n: number) =>
    Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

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

  const totalQty = cart.reduce((s, l) => s + l.quantity, 0);

  return (
    <>
    <ModalShell
      open={isPosModalOpen}
      onClose={() => setIsPosModalOpen(false)}
      size={completedOrder ? '3xl' : '5xl'}
      titleId="pos-modal-title"
      className={
        completedOrder
          ? 'transition-[max-width] duration-200 ease-out'
          : 'min-[600px]:!max-w-[1120px] transition-[max-width] duration-200 ease-out'
      }
    >
      <ModalHeader
        titleId="pos-modal-title"
        title="Point of Sale"
        subtitle="Counter sales, multi-tender settlement, and instant ledger posting"
        icon={<ShoppingCart className="h-4 w-4" />}
        tone="brand"
        onClose={() => setIsPosModalOpen(false)}
      />

      {completedOrder ? (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* Premium celebratory hero (shared transaction-success treatment) */}
            <div className="txn-success-hero border-b border-slate-200/80 dark:border-white/[0.08]">
              <div className="txn-success-bar" aria-hidden="true" />
              <div className="flex flex-col items-center px-6 pb-6 pt-7 text-center">
                <div className="txn-success-emblem mb-3.5">
                  <span className="txn-success-ring txn-success-ring-1" aria-hidden="true" />
                  <span className="txn-success-ring txn-success-ring-2" aria-hidden="true" />
                  {POS_CONFETTI_SPECS.map((p, i) => (
                    <span
                      key={i}
                      aria-hidden="true"
                      className={`txn-confetti ${p.round ? 'txn-confetti-round' : ''} ${p.colorClass}`}
                      style={
                        {
                          width: `${p.w}px`,
                          height: `${p.h}px`,
                          '--tx': `${p.tx}px`,
                          '--ty': `${p.ty}px`,
                          '--rot': `${p.rot}deg`,
                          '--c-delay': `${p.delay}ms`,
                        } as React.CSSProperties
                      }
                    />
                  ))}
                  <span className="txn-success-circle-bg" aria-hidden="true">
                    <svg
                      viewBox="0 0 48 48"
                      className="h-7 w-7"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <circle
                        cx="24"
                        cy="24"
                        r="20"
                        stroke="currentColor"
                        strokeOpacity="0.35"
                        strokeWidth="2.5"
                        className="txn-success-svg-ring"
                      />
                      <path
                        d="M15.5 24.5L21.5 30.5L33.5 18"
                        stroke="currentColor"
                        strokeWidth="3.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="txn-success-svg-check"
                      />
                    </svg>
                  </span>
                </div>

                <div
                  className="txn-fade-up mb-1.5 flex flex-wrap items-center justify-center gap-1.5"
                  style={{ '--t-delay': '120ms' } as React.CSSProperties}
                >
                  <span className="inline-flex items-center gap-1 text-2xs font-bold uppercase tracking-[0.1em] text-emerald-700 dark:text-emerald-300">
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    Point of Sale
                  </span>
                  <span className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                    Completed
                  </span>
                </div>

                <h3
                  className="txn-fade-up text-lg font-bold leading-tight tracking-tight text-slate-900 dark:text-white"
                  style={{ '--t-delay': '170ms' } as React.CSSProperties}
                >
                  Sale Completed — {completedOrder.receiptNumber}
                </h3>
                <p
                  className="txn-fade-up mt-1 max-w-md text-caption text-slate-600 dark:text-slate-400"
                  style={{ '--t-delay': '220ms' } as React.CSSProperties}
                >
                  Invoice {completedOrder.invoiceNumber} · GL Journal #
                  {completedOrder.journalTxnId} · Inventory &amp; Bank Register updated
                </p>

                <div
                  className="txn-amount-pop mt-4"
                  style={{ '--t-delay': '240ms' } as React.CSSProperties}
                >
                  <div className="text-2xs font-semibold uppercase tracking-[0.08em] text-slate-400">
                    Sale Total
                  </div>
                  <div className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatCurrency(completedOrder.total, currency)}
                  </div>
                </div>
              </div>
            </div>

            <div className="p-5 sm:p-6">
            <div className="mx-auto max-w-2xl space-y-4">

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div
                  className="modal-paper txn-paper-shimmer txn-fade-up space-y-2.5 p-4 text-caption"
                  style={{ '--t-delay': '260ms' } as React.CSSProperties}
                >
                  <div className="modal-section-title">
                    <User className="h-3.5 w-3.5" aria-hidden="true" />
                    Customer
                  </div>
                  <div className="text-body font-semibold text-slate-900 dark:text-white">
                    {completedOrder.customerName}
                  </div>
                  {completedOrder.customerPhone && (
                    <div className="inline-flex items-center gap-1.5 font-mono text-slate-500 dark:text-slate-400">
                      <Phone className="h-3 w-3" aria-hidden="true" />
                      {completedOrder.customerPhone}
                    </div>
                  )}
                </div>

                <div
                  className="modal-paper txn-paper-shimmer txn-fade-up space-y-2.5 p-4 text-caption"
                  style={{ '--t-delay': '310ms' } as React.CSSProperties}
                >
                  <div className="modal-section-title">
                    <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                    Tenders
                  </div>
                  <div className="space-y-1.5">
                    {completedOrder.tenders.map(t => (
                      <div key={t.id} className="flex justify-between gap-2 font-mono tabular-nums">
                        <span className="truncate text-slate-600 dark:text-slate-300">
                          {t.tenderMethod} ({t.accountLabel})
                        </span>
                        <span className="shrink-0 font-semibold text-slate-900 dark:text-white">
                          {formatCurrency(t.amount, currency)}
                        </span>
                      </div>
                    ))}
                    {completedOrder.changeDue > 0 && (
                      <div className="flex justify-between gap-2 border-t border-dashed border-slate-200 pt-1.5 font-mono font-semibold text-emerald-600 tabular-nums dark:border-white/[0.08] dark:text-emerald-400">
                        <span>Change Returned</span>
                        <span>{formatCurrency(completedOrder.changeDue, currency)}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div
                className="surface txn-fade-up space-y-2.5 p-4"
                style={{ '--t-delay': '360ms' } as React.CSSProperties}
              >
                <div className="modal-section-title">
                  <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Send Receipt via WhatsApp
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <label
                    className="text-2xs font-medium text-slate-600 dark:text-slate-300"
                    htmlFor="pos-receipt-phone"
                  >
                    Recipient phone
                  </label>
                  <div className="min-w-0 w-full min-[600px]:flex-1">
                    <input
                      id="pos-receipt-phone"
                      type="tel"
                      className="app-input app-input-mono"
                      placeholder={`+${countryContext.callingCode || '265'} 999 000 000`}
                      value={receiptPhoneInput}
                      onChange={e => {
                        setReceiptPhoneInput(e.target.value);
                        setReceiptDeliveryError(null);
                      }}
                    />
                  </div>
                </div>
                {receiptDeliveryError && (
                  <div className="text-caption text-rose-600 dark:text-rose-400">
                    {receiptDeliveryError}
                  </div>
                )}
                {receiptDeliveryState === 'whatsapp_opened' && receiptDeliveryRecord && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-caption text-brand-900 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-200">
                    <span>Conversation opened — confirm once sent:</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={receiptDeliveryBusy}
                        onClick={handleConfirmPosSent}
                        className="btn btn-primary btn-sm"
                      >
                        Confirm Sent
                      </button>
                      <button
                        type="button"
                        disabled={receiptDeliveryBusy}
                        onClick={handleCancelPosSend}
                        className="btn btn-secondary btn-sm"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {receiptLaunchUrl && receiptDeliveryState === 'failed' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openWhatsAppConversation(receiptLaunchUrl)}
                      className="btn btn-secondary btn-sm"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Conversation Link
                    </button>
                  </div>
                )}
              </div>
            </div>
            </div>
          </div>

          <footer className="modal-foot">
            <span className="modal-status">
              Receipt {completedOrder.receiptNumber} · {formatCurrency(completedOrder.total, currency)}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPosModalOpen(false)}
                className="btn btn-secondary modal-btn-secondary"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => handlePrintOrderReceipt(completedOrder)}
                className="btn btn-secondary modal-btn-secondary"
              >
                <Printer className="h-3.5 w-3.5" />
                Print Receipt
              </button>
              <button
                type="button"
                disabled={receiptDeliveryBusy}
                onClick={() => void handleSendReceiptViaWhatsApp(completedOrder, receiptPhoneInput)}
                className="btn btn-secondary modal-btn-secondary"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                {receiptDeliveryBusy ? 'Preparing…' : 'Send via WhatsApp'}
              </button>
              <button
                type="button"
                onClick={handleStartNewSale}
                className="btn modal-btn-primary"
              >
                <Plus className="h-3.5 w-3.5" />
                New POS Sale
              </button>
            </div>
          </footer>
        </>
      ) : (
        <>
          {isCompactPos && (
            <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-4 py-2 dark:border-white/[0.08] dark:bg-slate-900/60">
              <button
                type="button"
                onClick={() => setMobilePane('catalog')}
                aria-pressed={mobilePane === 'catalog'}
                className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
                  mobilePane === 'catalog'
                    ? 'bg-brand-600 text-white shadow-sm'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-white/10'
                }`}
              >
                Catalog &amp; Ticket ({cart.length})
              </button>
              <button
                type="button"
                onClick={() => setMobilePane('checkout')}
                aria-pressed={mobilePane === 'checkout'}
                className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
                  mobilePane === 'checkout'
                    ? 'bg-brand-600 text-white shadow-sm'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-white/10'
                }`}
              >
                Pay &amp; Total · {formatCurrency(totalDue, currency)}
              </button>
            </div>
          )}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden min-[900px]:flex-row">
            {/* LEFT WORKSPACE: SEARCH TOOLBAR, TICKET ITEMS TABLE, CATALOG OR RECEIPTS */}
            {(!isCompactPos || mobilePane === 'catalog') && (
            <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div className="shrink-0 space-y-2.5 border-b border-slate-200 px-4 py-3 min-[600px]:px-5 min-[600px]:py-3.5 dark:border-white/[0.08]">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-0 w-full min-[600px]:flex-1">
                    <input
                      type="text"
                      className="app-input"
                      aria-label="Scan or search items"
                      placeholder="Scan or type an item, service or SKU to add it…"
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowQuickPrint(true)}
                    className="btn btn-secondary btn-sm whitespace-nowrap shrink-0"
                  >
                    Quick copy / print
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCustomForm(v => !v)}
                    aria-expanded={showCustomForm}
                    aria-label="Custom line"
                    className={`btn btn-sm whitespace-nowrap shrink-0 ${
                      showCustomForm ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Custom line
                  </button>
                  <button
                    type="button"
                    aria-pressed={catalogTab === 'orders'}
                    onClick={() => setCatalogTab(prev => (prev === 'orders' ? 'all' : 'orders'))}
                    className={`btn btn-sm whitespace-nowrap shrink-0 ${
                      catalogTab === 'orders' ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    Receipts ({catalog?.recentOrders.length || 0})
                  </button>
                  <button
                    type="button"
                    aria-pressed={catalogTab === 'reports'}
                    onClick={() => setCatalogTab(prev => (prev === 'reports' ? 'all' : 'reports'))}
                    className={`btn btn-sm whitespace-nowrap shrink-0 ${
                      catalogTab === 'reports' ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                    Reports
                  </button>
                  <OnlineStatusBanner compact />
                </div>

                {showCustomForm && (
                  <form
                    onSubmit={handleAddCustomLine}
                    className="modal-paper grid grid-cols-1 gap-2 p-2.5 min-[600px]:grid-cols-[1fr_84px_104px_auto]"
                  >
                    <input
                      type="text"
                      className="app-input"
                      placeholder="Custom print / lamination description…"
                      value={customDesc}
                      onChange={e => setCustomDesc(e.target.value)}
                      required
                    />
                    <input
                      type="number"
                      min="1"
                      className="app-input app-input-mono text-right"
                      placeholder="Qty"
                      value={customQty}
                      onChange={e => setCustomQty(e.target.value)}
                      required
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="app-input app-input-mono text-right"
                      placeholder="Price"
                      value={customPrice}
                      onChange={e => setCustomPrice(e.target.value)}
                      required
                    />
                    <button type="submit" className="btn btn-primary btn-sm whitespace-nowrap">
                      Add
                    </button>
                  </form>
                )}
              </div>

              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 min-[600px]:p-5">
                {/* Ticket ledger table */}
                <div className="space-y-2.5">
                  <div className="modal-section-title">
                    <span>Ticket items</span>
                  </div>

                  {isPhoneTicket ? (
                    <div className="space-y-2">
                      {cart.length === 0 ? (
                        <div className="surface py-6 px-3 text-center text-caption text-slate-500 dark:text-slate-400">
                          Ticket is empty — scan, search, or tap a product below to add it.
                        </div>
                      ) : (
                        cart.map((line, idx) => (
                          <div key={line.key} className="surface space-y-2 p-3 text-xs">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-900 dark:text-white">
                                  <span className="mr-1.5 font-mono text-slate-400">#{idx + 1}</span>
                                  {line.description}
                                </div>
                                {line.quickPrint ? (
                                  <div className="mt-0.5 text-2xs text-brand-700 dark:text-brand-300">
                                    Print job · {line.quickPrint.estimate.sheetsUsed.toLocaleString()} sheets · cost{' '}
                                    {formatCurrency(line.quickPrint.estimate.totalCost, currency)}
                                  </div>
                                ) : (
                                  line.sku !== 'CUSTOM' && (
                                    <div className="mt-0.5 font-mono text-2xs text-slate-400 dark:text-slate-500">
                                      {line.sku}
                                    </div>
                                  )
                                )}
                                {(() => {
                                  const pLine = preview?.lines?.[idx];
                                  if (!pLine || line.quickPrint) return null;
                                  const hasSavings = pLine.appliedDiscountPct > 0 || pLine.resolvedPrice !== pLine.listPrice;
                                  if (!hasSavings && !pLine.nextTierBreak) return null;
                                  return (
                                    <div className="mt-0.5 space-y-0.5 text-2xs">
                                      {hasSavings && (
                                        <div className="text-emerald-700 dark:text-emerald-400">
                                          {pLine.appliedRuleName || pLine.appliedPriceSource.replace(/_/g, ' ')} ·{' '}
                                          <span className="font-mono">{formatCurrency(pLine.resolvedPrice, currency)}</span>
                                          {pLine.appliedDiscountPct > 0 ? ` (-${pLine.appliedDiscountPct}%)` : ''}
                                        </div>
                                      )}
                                      {pLine.nextTierBreak && (
                                        <div className="text-brand-600 dark:text-brand-400">
                                          Buy {pLine.nextTierBreak.minQty}+ for{' '}
                                          {formatCurrency(pLine.nextTierBreak.unitPrice, currency)}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}
                              </div>
                              <button
                                type="button"
                                aria-label={`Remove ${line.description}`}
                                title={`Remove ${line.description}`}
                                onClick={() => setCart(prev => prev.filter(x => x.key !== line.key))}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                              <div>
                                {line.quickPrint ? (
                                  <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                                    Qty: {line.quantity}
                                  </span>
                                ) : (
                                  <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 p-0.5 dark:border-white/10">
                                    <button
                                      type="button"
                                      aria-label={`Decrease quantity for ${line.description}`}
                                      onClick={() => updateCartQty(line.key, -1)}
                                      className="inline-flex h-7 w-7 items-center justify-center rounded text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                                    >
                                      <Minus className="h-3 w-3" />
                                    </button>
                                    <span className="w-7 text-center font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                                      {line.quantity}
                                    </span>
                                    <button
                                      type="button"
                                      aria-label={`Increase quantity for ${line.description}`}
                                      onClick={() => updateCartQty(line.key, 1)}
                                      className="inline-flex h-7 w-7 items-center justify-center rounded text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                                    >
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                {line.quickPrint ? (
                                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                                    @{plainAmount(line.unitPrice)}
                                  </span>
                                ) : (
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    aria-label={`Rate for ${line.description}`}
                                    className="app-input app-input-mono w-24 text-right text-xs"
                                    value={line.unitPrice}
                                    onChange={e => updateCartPrice(line.key, Number(e.target.value) || 0)}
                                  />
                                )}
                                <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                                  {formatCurrency(
                                    !line.quickPrint && !line.manualOverride && preview?.lines?.[idx]
                                      ? preview.lines[idx].lineTotal
                                      : line.quantity * line.unitPrice,
                                    currency
                                  )}
                                </span>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  ) : (
                    <div className="surface overflow-x-auto">
                      <table className="data-table data-table-compact min-w-[540px]">
                        <thead>
                          <tr>
                            <th className="w-10 text-center">SN</th>
                            <th>Item</th>
                            <th className="w-28 text-center">Qty</th>
                            <th className="w-24 text-right numeric-cell">Price</th>
                            <th className="w-28 text-right numeric-cell">Amount</th>
                            <th className="w-10" />
                          </tr>
                        </thead>
                        <tbody>
                          {cart.length === 0 ? (
                            <tr>
                              <td
                                colSpan={6}
                                className="py-6 text-center text-caption text-slate-500 dark:text-slate-400"
                              >
                                Ticket is empty — scan, search, or tap a product below to add it.
                              </td>
                            </tr>
                          ) : (
                            cart.map((line, idx) => (
                              <tr key={line.key}>
                                <td className="text-center font-mono tabular-nums text-slate-500">
                                  {idx + 1}
                                </td>
                                <td>
                                  <div className="truncate font-medium text-slate-900 dark:text-white">
                                    {line.description}
                                  </div>
                                  {line.quickPrint ? (
                                    <div className="truncate text-2xs text-brand-700 dark:text-brand-300">
                                      Print job · {line.quickPrint.estimate.sheetsUsed.toLocaleString()} sheets · cost{' '}
                                      {formatCurrency(line.quickPrint.estimate.totalCost, currency)}
                                    </div>
                                  ) : (
                                    line.sku !== 'CUSTOM' && (
                                      <div className="font-mono text-2xs text-slate-400 dark:text-slate-500">
                                        {line.sku}
                                      </div>
                                    )
                                  )}
                                  {(() => {
                                    const pLine = preview?.lines?.[idx];
                                    if (!pLine || line.quickPrint) return null;
                                    const hasSavings = pLine.appliedDiscountPct > 0 || pLine.resolvedPrice !== pLine.listPrice;
                                    if (!hasSavings && !pLine.nextTierBreak) return null;
                                    return (
                                      <div className="mt-0.5 space-y-0.5 text-2xs">
                                        {hasSavings && (
                                          <div className="text-emerald-700 dark:text-emerald-400">
                                            {pLine.appliedRuleName || pLine.appliedPriceSource.replace(/_/g, ' ')}
                                            {pLine.appliedDiscountPct > 0 ? ` (-${pLine.appliedDiscountPct}%)` : ''}
                                          </div>
                                        )}
                                        {pLine.nextTierBreak && (
                                          <div className="text-brand-600 dark:text-brand-400">
                                            Buy {pLine.nextTierBreak.minQty}+ for {formatCurrency(pLine.nextTierBreak.unitPrice, currency)}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </td>
                                <td className="text-center">
                                  {line.quickPrint ? (
                                    <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                                      {line.quantity}
                                    </span>
                                  ) : (
                                    <div className="inline-flex items-center justify-center gap-0.5">
                                      <button
                                        type="button"
                                        aria-label={`Decrease quantity for ${line.description}`}
                                        onClick={() => updateCartQty(line.key, -1)}
                                        className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                                      >
                                        <Minus className="h-3 w-3" />
                                      </button>
                                      <span className="w-7 text-center font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                                        {line.quantity}
                                      </span>
                                      <button
                                        type="button"
                                        aria-label={`Increase quantity for ${line.description}`}
                                        onClick={() => updateCartQty(line.key, 1)}
                                        className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                                      >
                                        <Plus className="h-3 w-3" />
                                      </button>
                                    </div>
                                  )}
                                </td>
                                <td className="text-right numeric-cell">
                                  {line.quickPrint ? (
                                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                                      {plainAmount(line.unitPrice)}
                                    </span>
                                  ) : (
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      aria-label={`Rate for ${line.description}`}
                                      className="w-full rounded border-0 bg-transparent px-1 py-1 text-right font-mono tabular-nums text-slate-800 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                                      value={line.unitPrice}
                                      onChange={e => updateCartPrice(line.key, Number(e.target.value) || 0)}
                                    />
                                  )}
                                </td>
                                <td className="text-right numeric-cell font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                                  {plainAmount(
                                    !line.quickPrint && !line.manualOverride && preview?.lines?.[idx]
                                      ? preview.lines[idx].lineTotal
                                      : line.quantity * line.unitPrice
                                  )}
                                </td>
                                <td className="text-center">
                                  <button
                                    type="button"
                                    aria-label={`Remove ${line.description}`}
                                    title={`Remove ${line.description}`}
                                    onClick={() => setCart(prev => prev.filter(x => x.key !== line.key))}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {cart.length > 0 && (
                    <div className="flex items-center justify-between text-caption text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums">
                        {cart.length} item{cart.length === 1 ? '' : 's'} · {totalQty} qty
                      </span>
                      <button
                        type="button"
                        onClick={() => setCart([])}
                        className="text-2xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                      >
                        Clear ticket
                      </button>
                    </div>
                  )}
                </div>

                {loading && !catalog ? (
                  <div className="py-10 text-center text-caption text-slate-500 dark:text-slate-400">
                    Loading live inventory &amp; POS catalog…
                  </div>
                ) : catalogTab === 'reports' ? (
                  <PosReportsPanel compact initialTab="X" />
                ) : catalogTab === 'orders' ? (
                  <div className="space-y-2.5">
                    <div className="modal-section-title">
                      <span>Recent receipts</span>
                    </div>
                    <div className="surface overflow-hidden">
                      {catalog?.recentOrders.length === 0 ? (
                        <div className="py-10 text-center text-caption text-slate-500 dark:text-slate-400">
                          No POS receipts recorded yet.
                        </div>
                      ) : (
                        <div className="divide-y divide-dashed divide-slate-200 dark:divide-white/[0.08]">
                          {catalog?.recentOrders.map(ord => (
                            <div
                              key={ord.id}
                              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-body"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono font-semibold text-brand-600 dark:text-brand-400">
                                    {ord.receiptNumber}
                                  </span>
                                  <span className="truncate font-medium text-slate-900 dark:text-white">
                                    {ord.customerName}
                                  </span>
                                  <span className="text-2xs font-medium uppercase text-slate-500 dark:text-slate-400">
                                    {ord.status}
                                  </span>
                                </div>
                                <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
                                  {ord.orderDate} · {ord.tenders.map(t => t.tenderMethod).join(' + ')}
                                  {ord.journalTxnId ? ` · JE #${ord.journalTxnId}` : ''}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5">
                                <span className="mr-1 font-mono text-body font-semibold tabular-nums text-slate-900 dark:text-white">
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
                                      onClick={() => handleVoidOrder(ord.id)}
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
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="modal-section-title">
                      <span>Catalog</span>
                    </div>

                    <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.06]">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'printing_service', label: 'Printing services' },
                          { id: 'printed_product', label: 'Printed products' },
                          { id: 'stationery', label: 'Stationery' },
                        ] as const
                      ).map(tab => (
                        <button
                          key={tab.id}
                          type="button"
                          aria-pressed={catalogTab === tab.id}
                          onClick={() => setCatalogTab(tab.id)}
                          className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-caption font-semibold transition-colors ${
                            catalogTab === tab.id
                              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    {filteredItems.length === 0 ? (
                      <div className="modal-paper py-8 text-center text-caption text-slate-500 dark:text-slate-400">
                        No matching catalog items found. Try another search or add a custom line.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2.5 min-[390px]:grid-cols-2 xl:grid-cols-3">
                        {filteredItems.map(item => {
                          const hasCardPicture =
                            showPosPictures && (Boolean(item.imageUrl) || showMissingPicturePlaceholder);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                item.variants.length > 0 ? setVariantPickerItem(item) : addItemToCart(item)
                              }
                              aria-label={
                                item.variants.length > 0
                                  ? `Select variant for ${item.name}`
                                  : `Add ${item.name} to ticket`
                              }
                              className="surface flex min-h-[94px] flex-col justify-between p-3 text-left transition-colors hover:border-brand-500 hover:bg-brand-50/30 focus-visible:outline-2 focus-visible:outline-brand-600 dark:hover:border-brand-400 dark:hover:bg-brand-500/10"
                            >
                              {hasCardPicture && posPictureLayout === 'card_banner' && (
                                <ItemThumbnail
                                  src={item.imageUrl}
                                  alt={item.name}
                                  showPlaceholder={showMissingPicturePlaceholder}
                                  size="banner"
                                  className="mb-2"
                                />
                              )}
                              <span className="flex min-w-0 items-start gap-2.5">
                                {hasCardPicture && posPictureLayout !== 'card_banner' && (
                                  <ItemThumbnail
                                    src={item.imageUrl}
                                    alt={item.name}
                                    showPlaceholder={showMissingPicturePlaceholder}
                                    size="md"
                                  />
                                )}
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-semibold text-slate-900 dark:text-white">
                                    {item.name}
                                  </span>
                                  <span className="mt-0.5 block truncate font-mono text-2xs text-slate-500 dark:text-slate-400">
                                    {item.sku} ·{' '}
                                    {item.availableQty !== null
                                      ? `${item.availableQty} ${item.unitLabel} in stock`
                                      : item.itemType.replace(/_/g, ' ')}
                                  </span>
                                </span>
                              </span>
                              <span className="mt-2 block font-mono text-sm font-bold tabular-nums text-brand-700 dark:text-brand-300">
                                {itemPriceLabel(item)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <AiAssistPanel
                      context={`Customer: ${activeCustomerLabel} · Total due: ${formatCurrency(totalDue, currency)}`}
                      suggestions={['What is our cash position today?', 'Which items are low on stock?', 'Summarise today’s sales']}
                    />
                  </div>
                )}
              </div>
              {isCompactPos && cart.length > 0 && (
                <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-2.5 dark:border-white/[0.08] dark:bg-slate-900">
                  <button
                    type="button"
                    onClick={() => setMobilePane('checkout')}
                    className="btn modal-btn-primary w-full justify-between"
                  >
                    <span>Review &amp; Pay ({totalQty})</span>
                    <span className="font-mono font-bold tabular-nums">{formatCurrency(totalDue, currency)}</span>
                  </button>
                </div>
              )}
            </section>
            )}

            {/* RIGHT SIDEBAR: SUMMARY, CUSTOMER, DISCOUNTS & SETTLEMENT */}
            {(!isCompactPos || mobilePane === 'checkout') && (
            <aside className="min-h-0 flex-1 space-y-4 overflow-y-auto border-t border-slate-200 bg-slate-50/70 p-4 text-body min-[600px]:p-5 dark:border-white/[0.08] dark:bg-slate-900/50 min-[900px]:w-[340px] min-[900px]:flex-none min-[900px]:shrink-0 min-[900px]:border-t-0 min-[900px]:border-l">
              {/* Total summary card */}
              <div className="modal-paper space-y-2 p-3.5 text-caption">
                <div className="modal-section-title">
                  <span>Summary</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Subtotal</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {formatCurrency(
                      preview?.netSubtotal ?? cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0),
                      currency
                    )}
                  </span>
                </div>
                {(preview?.totalDiscount || 0) > 0 && (
                  <div className="flex justify-between gap-2 text-emerald-600 dark:text-emerald-400">
                    <span>Discounts</span>
                    <span className="font-mono font-semibold tabular-nums">
                      −{formatCurrency(preview?.totalDiscount || 0, currency)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    Tax ({isTaxExempt ? 0 : taxRate}%)
                  </span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {formatCurrency(preview?.taxAmount || 0, currency)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2 border-t border-slate-200 pt-2 dark:border-white/[0.08]">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Total due</span>
                  <span className="font-mono text-xl font-bold tabular-nums text-brand-600 dark:text-brand-400">
                    {formatCurrency(totalDue, currency)}
                  </span>
                </div>
              </div>

              {/* Customer */}
              <div className="space-y-2.5">
                <div className="modal-section-title">
                  <span>Customer</span>
                </div>
                <div>
                  <label className="app-label" htmlFor="pos-customer">
                    Customer account
                  </label>
                  <select
                    id="pos-customer"
                    className="app-input"
                    aria-label="Customer account"
                    value={customerId}
                    onChange={e => handleSelectCustomer(e.target.value)}
                  >
                    <option value="">Walk-In Cash Customer</option>
                    {catalog?.customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.companyName} {c.phone ? `(${c.phone})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                {!customerId && (
                  <div className="grid grid-cols-1 gap-2 min-[600px]:grid-cols-2">
                    <div>
                      <label className="app-label" htmlFor="pos-walkin-name">
                        Walk-in name
                      </label>
                      <input
                        id="pos-walkin-name"
                        type="text"
                        className="app-input"
                        aria-label="Walk-in customer name"
                        placeholder="Walk-in name"
                        value={walkInName}
                        onChange={e => setWalkInName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="app-label" htmlFor="pos-walkin-phone">
                        WhatsApp phone
                      </label>
                      <input
                        id="pos-walkin-phone"
                        type="text"
                        className="app-input app-input-mono"
                        aria-label="Walk-in WhatsApp phone"
                        placeholder="+265…"
                        value={walkInPhone}
                        onChange={e => setWalkInPhone(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Discounts & Tax */}
              <div className="space-y-2.5">
                <div className="modal-section-title">
                  <span>Discounts &amp; tax</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <input
                      type="text"
                      list="pos-promo-list"
                      aria-label="Promo code"
                      className="app-input app-input-mono uppercase"
                      placeholder="Promo code"
                      value={promoCode}
                      onChange={e => setPromoCode(e.target.value.toUpperCase())}
                    />
                    <datalist id="pos-promo-list">
                      {catalog?.activePromotions.map(p => (
                        <option key={p.id} value={p.code}>
                          {p.name}
                        </option>
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <input
                      type="text"
                      list="pos-ref-list"
                      aria-label="Referral code"
                      className="app-input app-input-mono uppercase"
                      placeholder="Referral code"
                      value={referralCode}
                      onChange={e => setReferralCode(e.target.value.toUpperCase())}
                    />
                    <datalist id="pos-ref-list">
                      {catalog?.activeReferralCodes.map(r => (
                        <option key={r.id} value={r.code}>
                          {r.referrerName}
                        </option>
                      ))}
                    </datalist>
                  </div>
                </div>

                {preview?.promoApplied && (
                  <div className="text-2xs font-medium text-emerald-600 dark:text-emerald-400">
                    Promo {preview.promoApplied.code} applied (-
                    {formatCurrency(preview.promoDiscount, currency)})
                  </div>
                )}
                {preview?.referralApplied && (
                  <div className="text-2xs font-medium text-brand-600 dark:text-brand-400">
                    Referral {preview.referralApplied.code} ({preview.referralApplied.referrerName})
                    · Referee -{formatCurrency(preview.referralDiscount, currency)} · Advocate Reward{' '}
                    {formatCurrency(preview.referralApplied.rewardAmount, currency)}
                  </div>
                )}

                <div className="flex items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-caption text-slate-700 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={isTaxExempt}
                      onChange={e => setIsTaxExempt(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 accent-brand-600"
                    />
                    Tax-exempt
                  </label>
                  <div className="flex items-center gap-1.5 text-caption">
                    <span className="text-slate-500 dark:text-slate-400">Tax %</span>
                    <div className="w-16">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.5"
                        aria-label="Tax rate percent"
                        disabled={isTaxExempt}
                        className="app-input app-input-mono text-right"
                        value={taxRate}
                        onChange={e => setTaxRate(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Payment Method */}
              <div className="space-y-3">
                <div className="modal-section-title">
                  <span>Payment Method</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'cash', label: 'Cash' },
                      { id: 'mobile_money', label: 'Mobile money' },
                      { id: 'card', label: 'Card' },
                      { id: 'bank_transfer', label: 'Bank' },
                      { id: 'split', label: 'Split' },
                      { id: 'on_account', label: 'On account' },
                    ] as const
                  ).map(m => {
                    const active = tenderMode === m.id;
                    const isAllowed =
                      m.id === 'split'
                        ? catalog?.posSettings?.allowSplitPayments ?? true
                        : catalog?.acceptedMethods
                        ? catalog.acceptedMethods[m.id] !== false
                        : true;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={!isAllowed}
                        title={
                          !isAllowed
                            ? 'Disabled in Master Settings Centre → Payment Details / Sales & POS'
                            : undefined
                        }
                        onClick={() => {
                          if (!isAllowed) return;
                          if (m.id === 'split') initSplitMode();
                          else setTenderMode(m.id);
                        }}
                        className={`flex h-8 items-center justify-center rounded-lg border px-2 text-caption font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                          active
                            ? 'border-brand-600 bg-brand-600 text-white shadow-sm'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-brand-500 hover:text-brand-700 dark:border-white/[0.12] dark:bg-white/[0.04] dark:text-slate-200 dark:hover:border-brand-400 dark:hover:text-brand-200'
                        }`}
                      >
                        <span className="truncate">{m.label}</span>
                      </button>
                    );
                  })}
                </div>

                {tenderMode !== 'split' && tenderMode !== 'on_account' && (
                  <>
                    {tenderMode === 'cash' ? (
                      <>
                        <div>
                          <label className="app-label">Cash tendered ({currency})</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            className="app-input app-input-mono text-right font-semibold tabular-nums"
                            placeholder={totalDue.toFixed(2)}
                            value={amountTendered}
                            onChange={e => setAmountTendered(e.target.value)}
                          />
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="text-caption text-slate-600 dark:text-slate-300">Change due</span>
                          <span className="font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                            {formatCurrency(cashChangeDue, currency)}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div>
                        <label className="app-label">Transaction / Reference #</label>
                        <input
                          type="text"
                          className="app-input app-input-mono"
                          placeholder="MoMo Ref / Card Auth Code"
                          value={paymentRef}
                          onChange={e => setPaymentRef(e.target.value)}
                        />
                      </div>
                    )}
                  </>
                )}

                {tenderMode === 'split' && (
                  <div className="space-y-2">
                    <div className="text-2xs font-semibold text-slate-600 dark:text-slate-300">
                      Split Payment Methods <span className="text-rose-600">*</span>
                    </div>
                    {splitTenders.map((row, idx) => (
                      <div
                        key={row.key}
                        className="grid grid-cols-1 items-start gap-1.5 min-[600px]:grid-cols-[minmax(0,1fr)_96px_auto]"
                      >
                        <FinancialAccountSelector
                          ariaLabel={`Payment Method leg ${idx + 1}`}
                          value={row.depositAccountId}
                          onChange={acctId => {
                            const nextMethod = deriveTenderMethodFromAccount(
                              catalog?.depositAccounts,
                              acctId
                            );
                            setSplitTenders(prev =>
                              prev.map((r, i) =>
                                i === idx
                                  ? {
                                      ...r,
                                      depositAccountId: acctId,
                                      tenderMethod: nextMethod,
                                    }
                                  : r
                              )
                            );
                          }}
                          accounts={catalog?.depositAccounts}
                          includeCategories={['cash', 'bank', 'mobile_money', 'clearing', 'undeposited']}
                          includeUndeposited
                          className="app-input text-xs"
                          required
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          aria-label={`Split amount leg ${idx + 1}`}
                          className="app-input app-input-mono text-right"
                          value={row.amount}
                          onChange={e =>
                            setSplitTenders(prev =>
                              prev.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r))
                            )
                          }
                        />
                        {splitTenders.length > 2 && (
                          <button
                            type="button"
                            onClick={() =>
                              setSplitTenders(prev => prev.filter((_, i) => i !== idx))
                            }
                            aria-label={`Remove tender leg ${idx + 1}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    <div className="flex items-center justify-between text-2xs">
                      <button
                        type="button"
                        onClick={() =>
                          setSplitTenders(prev => [
                            ...prev,
                            {
                              key: `st-${Date.now()}`,
                              tenderMethod: 'Card',
                              depositAccountId: '',
                              amount: String(Math.max(0, splitRemaining)),
                              referenceNumber: '',
                            },
                          ])
                        }
                        className="font-semibold text-brand-600 hover:underline dark:text-brand-400"
                      >
                        + Add Tender Leg
                      </button>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          Math.abs(splitRemaining) <= 0.01
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        Remaining: {formatCurrency(splitRemaining, currency)}
                      </span>
                    </div>
                  </div>
                )}

                <label className="flex cursor-pointer items-center gap-2 text-caption text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={sendWhatsAppReceipt}
                    onChange={e => setSendWhatsAppReceipt(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-brand-600"
                  />
                  WhatsApp receipt (if rule enabled)
                </label>

                <div>
                  <label className="app-label" htmlFor="pos-notes">
                    Notes
                  </label>
                  <input
                    id="pos-notes"
                    type="text"
                    className="app-input"
                    placeholder="Optional receipt note…"
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                  />
                </div>
              </div>
            </aside>
            )}
          </div>

          {error && (
            <div
              role="alert"
              aria-live="assertive"
              className="border-t border-rose-200 bg-rose-50 px-5 py-2 dark:border-rose-500/20 dark:bg-rose-500/10"
            >
              <InlineAlert tone="error" onDismiss={() => setError(null)}>
                {error}
              </InlineAlert>
            </div>
          )}

          <footer className="modal-foot">
            <span className="modal-status">
              {loading && !catalog
                ? 'Loading POS catalog…'
                : `${cart.length} item${cart.length === 1 ? '' : 's'} · ${activeCustomerLabel} · ${formatCurrency(totalDue, currency)}`}
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setIsPosModalOpen(false)}
                className="btn btn-secondary modal-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || cart.length === 0 || !hasValidPaymentSelection}
                onClick={handleCheckout}
                className="btn modal-btn-primary"
              >
                {submitting
                  ? 'Posting sale…'
                  : `Complete sale · ${formatCurrency(totalDue, currency)}`}
              </button>
            </div>
          </footer>
        </>
      )}
    </ModalShell>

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
              <div className="mb-1 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                <ItemThumbnail
                  src={variantPickerItem.imageUrl}
                  alt={variantPickerItem.name}
                  showPlaceholder={showMissingPicturePlaceholder}
                  size="md"
                />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {variantPickerItem.name}
                  </div>
                  <div className="truncate font-mono text-2xs text-slate-500 dark:text-slate-400">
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
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-3 text-left transition-colors hover:border-brand-500 hover:bg-brand-50/60 focus-visible:outline-2 focus-visible:outline-brand-600 dark:border-white/10 dark:hover:border-brand-400 dark:hover:bg-brand-500/10"
              aria-label={`Add variant ${v.variantName} to ticket`}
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

    <QuickPrintJobModal
      open={isPosModalOpen && showQuickPrint}
      onClose={() => setShowQuickPrint(false)}
      onAdd={addQuickPrintJob}
      targetLabel="this ticket"
    />
    </>
  );
};
