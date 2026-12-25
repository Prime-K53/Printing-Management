import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { assertCanOpenPosShift } from './entitlements.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import {
  AccountingError,
  ActorContext,
  assertPeriodOpenForDate,
  getCompanyAccountingPrefs,
  JournalLineInput,
  postJournalEntry,
  reverseJournalEntry,
} from './accountingEngine.ts';
import {
  assertIsoDate,
  checkRouteIdempotency,
  computeTax4,
  divRoundBigInt,
  formatDecimal6,
  generateNextDocNumber,
  multiplyQty6ByRate4,
  parseDecimal6,
  recalculateCustomerBalance,
  resolveCommercialContext,
  resolveWorkflowAccounts,
  saveRouteIdempotency,
  todayIsoDate,
} from './commercialHelpers.ts';
import { consumeLineInventory } from './salesService.ts';
import { deriveFinancialAccountCategory, resolveEligibleFinancialAccount } from './bankingService.ts';
import {
  isStockManagedCategory,
  recordReturnDisposition,
  restockReturnedGoods,
  reverseLotAllocationsForSource,
} from './fifoLotService.ts';
import {
  accrueReferralEventAndJournal,
  buildWhatsAppUrl,
  evaluatePromotionDiscount4,
  evaluateReferralForOrder,
  interpolateTemplate,
  resolveSmartOpsAccounts,
} from './smartOpsService.ts';
import { getCompanyCountryContext } from './whatsappDeliveryService.ts';
import { normalizePhoneToInternational } from '../../shared/whatsapp.ts';
import { releaseReservation } from './referralBudgetService.ts';
import { reverseReferralReward } from './referralReversalService.ts';
import { serializeTerms } from './referralConfigService.ts';
import { listDomainTables, readMasterSettingsBundle } from './settingsService.ts';
import {
  computeProfitMetrics4,
  enforceDocumentPricingPolicy,
  listCustomerSegments,
  listPriceLists,
  resolveItemPrice,
} from './pricingEngineService.ts';
import {
  recordSalesInvoiceContribution,
  reverseContributionForPosRefund,
  reverseSalesInvoiceContribution,
} from './transportReserveService.ts';

export interface PosLineInput {
  itemId?: number | null;
  variantId?: number | null;
  variantName?: string | null;
  description: string;
  quantity: string | number;
  rate?: string | number;
  unitPrice?: string | number;
  manualOverride?: boolean;
  taxable?: boolean;
  isTaxable?: boolean;
  incomeAccountId?: number | null;
}

export interface PosTenderInput {
  tenderMethod: 'Cash' | 'Mobile Money' | 'Card' | 'Bank Transfer' | 'On Account';
  depositAccountId?: number | null;
  amount: string | number;
  referenceNumber?: string | null;
}

export interface PosCheckoutInput {
  customerId?: number | null;
  walkInCustomerName?: string | null;
  walkInCustomerPhone?: string | null;
  orderDate?: string;
  taxRate?: string | number;
  isTaxExempt?: boolean;
  promoCode?: string | null;
  promoId?: number | null;
  referralCode?: string | null;
  tenderMode: 'cash' | 'mobile_money' | 'card' | 'bank_transfer' | 'split' | 'on_account';
  depositToAccountId?: number | null;
  amountTendered?: string | number;
  tenders?: PosTenderInput[];
  notes?: string | null;
  sendWhatsAppReceipt?: boolean;
  branchId?: number | null;
  warehouseId?: number | null;
  idempotencyKey?: string | null;
  lines: PosLineInput[];
}

export async function getPosCatalogAndOrders(tx: Transaction, companyId: number) {
  const [
    compRes,
    itemsRes,
    variantsRes,
    customersRes,
    accountsRes,
    promosRes,
    refCodesRes,
    ordersRes,
    masterBundle,
    domainTables,
  ] = await Promise.all([
      tx.query<{
        name: string;
        phone: string | null;
        currency_symbol: string;
        base_currency: string;
        sales_tax_rate: string;
      }>(
        `SELECT name, phone, currency_symbol, base_currency, sales_tax_rate::text
           FROM companies WHERE id = $1 LIMIT 1`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT id, sku, name, item_type, COALESCE(is_stock_managed, FALSE) AS is_stock_managed,
                description, image_url, unit_cost::text, avg_cost::text,
                sales_price::text, on_hand::text, COALESCE(reserved_qty, 0)::text AS reserved_qty,
                usage_unit, is_taxable, income_account_id, barcode
           FROM inventory_items
          WHERE company_id = $1
            AND is_active = TRUE
            AND item_type IN ('stationery', 'printed_product', 'printing_service')
          ORDER BY name ASC`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT v.id, v.item_id, v.variant_name, v.sku,
                CASE
                  WHEN EXISTS (
                    SELECT 1 FROM item_bom_components vb
                     WHERE vb.company_id = v.company_id AND vb.parent_item_id = v.item_id AND vb.parent_variant_id = v.id
                  ) THEN (
                    SELECT COALESCE(ROUND(SUM(
                      (COALESCE(
                        (SELECT (il.landed_total_cost + COALESCE(il.cost_adjustment_total, 0)) / NULLIF(il.received_qty_base, 0)
                           FROM inventory_lots il
                          WHERE il.company_id = vr.company_id
                            AND il.item_id = vr.id
                            AND il.lot_status = 'open'
                            AND il.remaining_qty_base > 0
                          ORDER BY il.receipt_seq ASC, il.id ASC
                          LIMIT 1),
                        CASE
                          WHEN vr.avg_cost > 0 THEN vr.avg_cost
                          WHEN vr.purchase_unit_cost > 0 AND vr.conversion_factor > 0
                            THEN vr.purchase_unit_cost / vr.conversion_factor
                          ELSE vr.unit_cost
                        END
                      )) * vb.quantity_per_unit
                    ), 4), 0)::text
                    FROM item_bom_components vb
                    JOIN inventory_items vr
                      ON vr.company_id = vb.company_id AND vr.id = vb.raw_material_item_id
                    WHERE vb.company_id = v.company_id AND vb.parent_item_id = v.item_id AND vb.parent_variant_id = v.id
                  )
                  WHEN pi.item_type = 'printed_product' AND EXISTS (
                    SELECT 1 FROM item_bom_components pb
                     WHERE pb.company_id = v.company_id AND pb.parent_item_id = v.item_id AND pb.parent_variant_id IS NULL
                  ) THEN (
                    SELECT COALESCE(ROUND(SUM(
                      (COALESCE(
                        (SELECT (il.landed_total_cost + COALESCE(il.cost_adjustment_total, 0)) / NULLIF(il.received_qty_base, 0)
                           FROM inventory_lots il
                          WHERE il.company_id = pr.company_id
                            AND il.item_id = pr.id
                            AND il.lot_status = 'open'
                            AND il.remaining_qty_base > 0
                          ORDER BY il.receipt_seq ASC, il.id ASC
                          LIMIT 1),
                        CASE
                          WHEN pr.avg_cost > 0 THEN pr.avg_cost
                          WHEN pr.purchase_unit_cost > 0 AND pr.conversion_factor > 0
                            THEN pr.purchase_unit_cost / pr.conversion_factor
                          ELSE pr.unit_cost
                        END
                      )) * pb.quantity_per_unit
                    ), 4), 0)::text
                    FROM item_bom_components pb
                    JOIN inventory_items pr
                      ON pr.company_id = pb.company_id AND pr.id = pb.raw_material_item_id
                    WHERE pb.company_id = v.company_id AND pb.parent_item_id = v.item_id AND pb.parent_variant_id IS NULL
                  )
                  ELSE v.unit_cost::text
                END AS unit_cost,
                v.sales_price::text,
                v.on_hand::text, COALESCE(v.reserved_qty, 0)::text AS reserved_qty
           FROM item_variants v
           JOIN inventory_items pi
             ON pi.company_id = v.company_id AND pi.id = v.item_id
          WHERE v.company_id = $1 AND v.is_active = TRUE
          ORDER BY v.variant_name ASC`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT id, customer_type, customer_segment_id, price_list_id, name, company_name, phone, email, terms_label,
                credit_limit::text, balance::text, is_tax_exempt
           FROM customers
          WHERE company_id = $1 AND is_active = TRUE
          ORDER BY company_name ASC, id ASC`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT a.id, a.code, a.name, a.account_type, a.detail_type, a.bank_kind,
                a.balance::text, ba.institution_name, ba.account_mask
           FROM accounts a
           LEFT JOIN bank_accounts ba ON ba.company_id = a.company_id AND ba.gl_account_id = a.id
          WHERE a.company_id = $1
            AND a.is_active = TRUE
            AND COALESCE(ba.is_active, TRUE) = TRUE
            AND (
              a.account_type = 'Bank'
              OR (
                a.account_type = 'OtherCurrentAsset'
                AND (a.code = '1050' OR LOWER(a.name) LIKE '%undeposited%' OR LOWER(a.name) LIKE '%cash drawer%')
              )
            )
          ORDER BY CASE WHEN a.code IN ('1050', '1030', '1010') THEN 0 ELSE 1 END, a.code ASC, a.name ASC`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT id, code, name, discount_type, discount_value::text, min_order_amount::text, max_discount_amount::text
           FROM promotions
          WHERE company_id = $1 AND is_active = TRUE
          ORDER BY id DESC`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT rc.id, rc.code, rc.referrer_name, rp.referee_discount_type, rp.referee_discount_value::text
           FROM referral_codes rc
           JOIN referral_programs rp ON rp.company_id = rc.company_id AND rp.id = rc.program_id
          WHERE rc.company_id = $1 AND rc.is_active = TRUE AND rp.is_active = TRUE
          ORDER BY rc.id DESC`,
        [companyId]
      ),
      tx.query<any>(
        `SELECT po.*, c.company_name AS customer_name, c.phone AS customer_phone,
                i.invoice_number, a.code AS deposit_account_code, a.name AS deposit_account_name,
                COALESCE(NULLIF(cu.display_name, ''), cu.username, NULLIF(su.display_name, ''), su.username) AS cashier_name
           FROM pos_orders po
           JOIN customers c ON c.company_id = po.company_id AND c.id = po.customer_id
           JOIN invoices i ON i.company_id = po.company_id AND i.id = po.invoice_id
           LEFT JOIN accounts a ON a.company_id = po.company_id AND a.id = po.deposit_to_account_id
           LEFT JOIN users cu ON cu.id = po.created_by
           LEFT JOIN pos_shifts ps ON ps.company_id = po.company_id AND ps.id = po.shift_id
           LEFT JOIN users su ON su.id = ps.cashier_id
          WHERE po.company_id = $1
          ORDER BY po.created_at DESC, po.id DESC
          LIMIT 50`,
        [companyId]
      ),
      readMasterSettingsBundle(tx, companyId),
      listDomainTables(tx, companyId),
    ]);

  const variantsByItem = new Map<number, any[]>();
  for (const v of variantsRes.rows) {
    const iid = Number(v.item_id);
    const list = variantsByItem.get(iid) ?? [];
    list.push({
      id: Number(v.id),
      variantName: v.variant_name,
      sku: v.sku,
      unitCost: Number(v.unit_cost),
      salesPrice: toMoneyNumber(parseDecimal4(v.sales_price)),
      onHand: Number(v.on_hand) - Number(v.reserved_qty),
    });
    variantsByItem.set(iid, list);
  }

  const orderIds = ordersRes.rows.map(o => Number(o.id));
  const tendersByOrder = new Map<number, any[]>();
  if (orderIds.length > 0) {
    const tRes = await tx.query<any>(
      `SELECT pt.*, a.code AS account_code, a.name AS account_name
         FROM pos_order_tenders pt
         JOIN accounts a ON a.company_id = pt.company_id AND a.id = pt.deposit_account_id
        WHERE pt.company_id = $1 AND pt.pos_order_id = ANY($2::BIGINT[])
        ORDER BY pt.id ASC`,
      [companyId, orderIds]
    );
    for (const t of tRes.rows) {
      const oid = Number(t.pos_order_id);
      const list = tendersByOrder.get(oid) ?? [];
      list.push({
        id: Number(t.id),
        tenderMethod: t.tender_method,
        depositAccountId: Number(t.deposit_account_id),
        accountLabel: t.account_code ? `${t.account_code} ${t.account_name}` : t.account_name,
        amount: toMoneyNumber(parseDecimal4(t.amount)),
        referenceNumber: t.reference_number || null,
      });
      tendersByOrder.set(oid, list);
    }
  }

  // Real sold lines (item descriptions) so receipts can itemise the sale
  // instead of printing a single synthetic "POS Counter Sale" line.
  const linesByInvoice = new Map<number, any[]>();
  const invoiceIds = [...new Set(ordersRes.rows.map(o => Number(o.invoice_id)))];
  if (invoiceIds.length > 0) {
    const lRes = await tx.query<any>(
      `SELECT il.invoice_id, il.description, il.variant_name,
              il.quantity::text AS quantity, il.rate::text AS rate, il.amount::text AS amount
         FROM invoice_lines il
        WHERE il.company_id = $1 AND il.invoice_id = ANY($2::BIGINT[])
        ORDER BY il.invoice_id, il.line_order ASC`,
      [companyId, invoiceIds]
    );
    for (const l of lRes.rows) {
      const key = Number(l.invoice_id);
      const desc = String(l.description || '').trim();
      const variant = String(l.variant_name || '').trim();
      const list = linesByInvoice.get(key) ?? [];
      list.push({
        desc: variant && desc && !desc.includes(variant) ? `${desc} — ${variant}` : desc,
        qty: Number(l.quantity),
        price: toMoneyNumber(parseDecimal4(l.rate)),
        total: toMoneyNumber(parseDecimal4(l.amount)),
      });
      linesByInvoice.set(key, list);
    }
  }

  const comp = compRes.rows[0];
  return {
    company: {
      name: comp?.name || 'Printing Press',
      phone: comp?.phone || '',
      currencySymbol: comp?.currency_symbol || 'K',
      baseCurrency: comp?.base_currency || 'MWK',
      defaultTaxRate: Number(comp?.sales_tax_rate ?? 0),
    },
    posSettings: masterBundle.settings.salesPos,
    acceptedMethods: masterBundle.settings.paymentDetails.acceptedMethods,
    paymentAccounts: domainTables.paymentAccounts.filter(p => p.isActive),
    items: itemsRes.rows.map(it => ({
      id: Number(it.id),
      sku: it.sku,
      name: it.name,
      itemType: it.item_type,
      description: it.description || '',
      imageUrl: it.image_url || null,
      unitCost: Number(it.unit_cost),
      salesPrice: toMoneyNumber(parseDecimal4(it.sales_price)),
      availableQty:
        it.item_type === 'stationery'
          ? Math.max(0, Number(it.on_hand) - Number(it.reserved_qty))
          : null,
      unitLabel: it.usage_unit || 'Unit',
      isTaxable: Boolean(it.is_taxable),
      incomeAccountId: Number(it.income_account_id),
      barcode: it.barcode || null,
      variants: variantsByItem.get(Number(it.id)) ?? [],
    })),
    customerSegments: domainTables.customerSegments,
    priceLists: domainTables.priceLists,
    customers: customersRes.rows.map(c => ({
      id: Number(c.id),
      customerType: c.customer_type,
      customerSegmentId: c.customer_segment_id != null ? Number(c.customer_segment_id) : null,
      priceListId: c.price_list_id != null ? Number(c.price_list_id) : null,
      name: c.name,
      companyName: c.company_name,
      phone: c.phone || '',
      email: c.email || '',
      terms: c.terms_label || 'Net 30',
      creditLimit: c.credit_limit !== null ? toMoneyNumber(parseDecimal4(c.credit_limit)) : null,
      balance: toMoneyNumber(parseDecimal4(c.balance)),
      isTaxExempt: Boolean(c.is_tax_exempt),
    })),
    depositAccounts: accountsRes.rows.map(a => ({
      id: Number(a.id),
      code: a.code || '',
      name: a.name,
      accountType: a.account_type,
      detailType: a.detail_type || undefined,
      bankKind: a.bank_kind || null,
      accountCategory:
        a.account_type === 'OtherCurrentAsset'
          ? 'undeposited'
          : deriveFinancialAccountCategory(a.account_type, a.bank_kind, a.detail_type),
      institutionName: a.institution_name || null,
      accountMask: a.account_mask || null,
      balance: toMoneyNumber(parseDecimal4(a.balance)),
    })),
    activePromotions: promosRes.rows.map(p => ({
      id: Number(p.id),
      code: p.code,
      name: p.name,
      discountType: p.discount_type,
      discountValue: toMoneyNumber(parseDecimal4(p.discount_value)),
      minOrderAmount: toMoneyNumber(parseDecimal4(p.min_order_amount)),
      maxDiscountAmount: p.max_discount_amount !== null ? toMoneyNumber(parseDecimal4(p.max_discount_amount)) : null,
    })),
    activeReferralCodes: refCodesRes.rows.map(r => ({
      id: Number(r.id),
      code: r.code,
      referrerName: r.referrer_name,
      refereeDiscountType: r.referee_discount_type,
      refereeDiscountValue: toMoneyNumber(parseDecimal4(r.referee_discount_value)),
    })),
    recentOrders: ordersRes.rows.map(o => ({
      id: Number(o.id),
      receiptNumber: o.receipt_number,
      invoiceId: Number(o.invoice_id),
      invoiceNumber: o.invoice_number,
      customerId: Number(o.customer_id),
      customerName: o.customer_name,
      customerPhone: o.customer_phone || '',
      cashierName: o.cashier_name || '',
      orderDate: String(o.order_date).slice(0, 10),
      grossSubtotal: toMoneyNumber(parseDecimal4(o.gross_subtotal)),
      promoCode: o.promo_code || null,
      promoDiscount: toMoneyNumber(parseDecimal4(o.promo_discount)),
      referralDiscount: toMoneyNumber(parseDecimal4(o.referral_discount)),
      totalDiscount: toMoneyNumber(parseDecimal4(o.total_discount)),
      netSubtotal: toMoneyNumber(parseDecimal4(o.net_subtotal)),
      taxRate: Number(o.tax_rate),
      taxAmount: toMoneyNumber(parseDecimal4(o.tax_amount)),
      total: toMoneyNumber(parseDecimal4(o.total)),
      tenderMode: o.tender_mode,
      amountTendered: toMoneyNumber(parseDecimal4(o.amount_tendered)),
      changeDue: toMoneyNumber(parseDecimal4(o.change_due)),
      depositAccountLabel: o.deposit_account_code ? `${o.deposit_account_code} ${o.deposit_account_name}` : null,
      journalTxnId: o.journal_txn_id ? Number(o.journal_txn_id) : null,
      status: o.status,
      notes: o.notes || '',
      tenders: tendersByOrder.get(Number(o.id)) ?? [],
      lines: linesByInvoice.get(Number(o.invoice_id)) ?? [],
      createdAt: o.created_at,
    })),
  };
}

async function computePosPricing(
  tx: Transaction,
  companyId: number,
  orderDate: string,
  input: {
    lines: PosLineInput[];
    taxRate?: string | number;
    isTaxExempt?: boolean;
    promoCode?: string | null;
    promoId?: number | null;
    referralCode?: string | null;
    customerId?: number | null;
    orderRef?: string | null;
    branchId?: number | null;
    warehouseId?: number | null;
  }
) {
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new AccountingError(400, 'Cart cannot be empty', 'EMPTY_CART');
  }

  const { settings: masterSettings } = await readMasterSettingsBundle(tx, companyId);
  const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const allowPriceOverride =
    Boolean(masterSettings.salesPos?.allowPriceOverrideInPos) &&
    masterSettings.pricingRules?.allowManualPriceOverrides !== false;

  const preparedLines: Array<{
    itemId: number | null;
    variantId: number | null;
    variantName: string | null;
    itemType: string | null;
    description: string;
    quantity6: bigint;
    rate4: bigint;
    grossAmount4: bigint;
    netAmount4: bigint;
    taxable: boolean;
    incomeAccountId: number | null;
    listPrice: number | null;
    appliedPriceListId: number | null;
    appliedPricingRuleId: number | null;
    appliedPriceSource: string | null;
    appliedRuleName: string | null;
    appliedDiscountPct: number | null;
    appliedAdjustmentAmount: number | null;
    appliedAdjustmentPct: number | null;
    resolvedUnitCost: number | null;
    nextTierBreak: { minQty: number; unitPrice: number; discountPct: number; ruleName: string } | null;
  }> = [];

  let grossSubtotal4 = 0n;
  for (let i = 0; i < input.lines.length; i++) {
    const raw = input.lines[i];
    const desc = String(raw.description || '').trim();
    if (!desc) throw new AccountingError(400, `Line ${i + 1}: description is required`);
    const qty6 = parseDecimal6(raw.quantity);
    if (qty6 <= 0n) throw new AccountingError(400, `Line ${i + 1}: quantity must be positive`);
    const effectiveRate = raw.rate ?? raw.unitPrice ?? '0';
    let rate4 = parseDecimal4(effectiveRate);
    if (rate4 < 0n) throw new AccountingError(400, `Line ${i + 1}: rate cannot be negative`);

    let itemType: string | null = null;
    let incomeAccountId = raw.incomeAccountId ? Number(raw.incomeAccountId) : null;
    let listPrice: number | null = null;
    let appliedPriceListId: number | null = null;
    let appliedPricingRuleId: number | null = null;
    let appliedPriceSource: string | null = null;
    let appliedRuleName: string | null = null;
    let appliedDiscountPct: number | null = null;
    let appliedAdjustmentAmount: number | null = null;
    let appliedAdjustmentPct: number | null = null;
    let resolvedUnitCost: number | null = null;
    let nextTierBreak: { minQty: number; unitPrice: number; discountPct: number; ruleName: string } | null = null;

    if (raw.itemId) {
      const itRes = await tx.query<{ item_type: string; income_account_id: number }>(
        `SELECT item_type, income_account_id FROM inventory_items WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, Number(raw.itemId)]
      );
      if (itRes.rows.length > 0) {
        itemType = itRes.rows[0].item_type;
        if (!incomeAccountId) incomeAccountId = Number(itRes.rows[0].income_account_id);
      }

      // Server-authoritative price calculation: ALWAYS recompute from DB rules
      const resolved = await resolveItemPrice(tx, companyId, {
        customerId: input.customerId ?? null,
        branchId: input.branchId ?? null,
        warehouseId: input.warehouseId ?? null,
        itemId: Number(raw.itemId),
        variantId: raw.variantId ? Number(raw.variantId) : null,
        quantity: Number(formatDecimal6(qty6)),
        asOfDate: orderDate,
      });
      listPrice = resolved.listPrice;
      appliedPriceListId = resolved.priceListId;
      appliedPricingRuleId = resolved.appliedRuleId;
      appliedPriceSource = resolved.appliedSource;
      appliedRuleName = resolved.appliedRuleName;
      appliedDiscountPct = resolved.discountPct;
      appliedAdjustmentAmount = resolved.adjustmentAmount ?? null;
      appliedAdjustmentPct = resolved.adjustmentPct ?? null;
      resolvedUnitCost = resolved.unitCost ?? null;
      nextTierBreak = resolved.nextTierBreak;

      const usingManualOverride = Boolean(raw.manualOverride) && allowPriceOverride;
      if (!usingManualOverride) {
        // Ignore tampered browser prices completely on catalog items
        rate4 = parseDecimal4(resolved.resolvedPrice);
      } else if (
        resolved.minAllowedPrice !== null &&
        Number(formatDecimal4(rate4)) < resolved.minAllowedPrice - 0.0001
      ) {
        throw new AccountingError(
          409,
          `Line ${i + 1} override price is below minimum allowed selling price (${resolved.minAllowedPrice.toFixed(2)}).`,
          'BELOW_MIN_SELLING_PRICE'
        );
      }
    }

    const grossAmount4 = multiplyQty6ByRate4(qty6, rate4, roundingMode);

    grossSubtotal4 += grossAmount4;
    preparedLines.push({
      itemId: raw.itemId ? Number(raw.itemId) : null,
      variantId: raw.variantId ? Number(raw.variantId) : null,
      variantName: raw.variantName?.trim() || null,
      itemType,
      description: desc,
      quantity6: qty6,
      rate4,
      grossAmount4,
      netAmount4: grossAmount4,
      taxable: (raw.taxable !== undefined ? Boolean(raw.taxable) : Boolean(raw.isTaxable ?? true)) && !input.isTaxExempt,
      incomeAccountId,
      listPrice,
      appliedPriceListId,
      appliedPricingRuleId,
      appliedPriceSource,
      appliedRuleName,
      appliedDiscountPct,
      appliedAdjustmentAmount,
      appliedAdjustmentPct,
      resolvedUnitCost,
      nextTierBreak,
    });
  }

  let promoMatch: Awaited<ReturnType<typeof evaluatePromotionDiscount4>> | null = null;
  if (input.promoId || (input.promoCode && input.promoCode.trim())) {
    promoMatch = await evaluatePromotionDiscount4(
      tx,
      companyId,
      { promoId: input.promoId, promoCode: input.promoCode },
      orderDate,
      grossSubtotal4,
      preparedLines.map(l => ({
        itemId: l.itemId,
        itemType: l.itemType,
        lineAmount4: l.grossAmount4,
        quantity6: l.quantity6,
        rate4: l.rate4,
      }))
    );
  }

  const promoDiscount4 = promoMatch ? promoMatch.discount4 : 0n;

  let referralMatch: Awaited<ReturnType<typeof evaluateReferralForOrder>> | null = null;
  // D1-A: a referral discount cannot be combined with another promotional discount.
  if (input.referralCode && input.referralCode.trim() && promoDiscount4 === 0n) {
    const eligibleLines = preparedLines.map(l => ({
      itemId: l.itemId ?? null,
      itemType: l.itemType ?? null,
      grossAmount4: l.grossAmount4,
    }));
    referralMatch = await evaluateReferralForOrder(tx, companyId, input.referralCode, orderDate, {
      eligibleLines,
      customerId: input.customerId ?? null,
      orderRef: input.orderRef ?? null,
    });
  }

  let referralDiscount4 = referralMatch ? referralMatch.refereeDiscount4 : 0n;
  if (promoDiscount4 + referralDiscount4 > grossSubtotal4) {
    referralDiscount4 = grossSubtotal4 - promoDiscount4;
  }
  const totalDiscount4 = promoDiscount4 + referralDiscount4;
  const netSubtotal4 = grossSubtotal4 - totalDiscount4;

  // Enforce global document discount & below-cost policy on POS channel
  if (totalDiscount4 > 0n) {
    const estCost4 = preparedLines.reduce((sum, l) => {
      if (!l.resolvedUnitCost || l.resolvedUnitCost <= 0) return sum;
      return sum + multiplyQty6ByRate4(l.quantity6, parseDecimal4(l.resolvedUnitCost), roundingMode);
    }, 0n);
    await enforceDocumentPricingPolicy(tx, companyId, {
      channel: 'pos',
      grossSubtotal4,
      discount4: totalDiscount4,
      totalEstimatedCost4: estCost4,
      isManualDiscount: false,
    });
  }

  // Proportionally distribute discount across lines so invoice_lines.amount stays >= 0 and sums to netSubtotal4
  if (totalDiscount4 > 0n && grossSubtotal4 > 0n) {
    let allocatedDisc4 = 0n;
    for (let i = 0; i < preparedLines.length; i++) {
      const l = preparedLines[i];
      let lineDisc4: bigint;
      if (i === preparedLines.length - 1) {
        lineDisc4 = totalDiscount4 - allocatedDisc4;
      } else {
        lineDisc4 = divRoundBigInt(l.grossAmount4 * totalDiscount4, grossSubtotal4, roundingMode);
      }
      if (lineDisc4 > l.grossAmount4) lineDisc4 = l.grossAmount4;
      allocatedDisc4 += lineDisc4;
      l.netAmount4 = l.grossAmount4 - lineDisc4;
    }
    // Fix any residual 0.0001 rounding remainder on largest line if needed
    const diff = totalDiscount4 - allocatedDisc4;
    if (diff !== 0n) {
      const target = preparedLines.find(l => l.netAmount4 >= diff) ?? preparedLines[0];
      target.netAmount4 -= diff;
    }
  }

  const taxRatePct6 = input.isTaxExempt ? 0n : parseDecimal6(input.taxRate ?? 0);
  const netTaxable4 = preparedLines.filter(l => l.taxable).reduce((s, l) => s + l.netAmount4, 0n);
  const taxAmount4 = computeTax4(netTaxable4, taxRatePct6, roundingMode);
  const total4 = netSubtotal4 + taxAmount4;

  return {
    preparedLines,
    grossSubtotal4,
    promoMatch,
    promoDiscount4,
    referralMatch,
    referralDiscount4,
    totalDiscount4,
    netSubtotal4,
    taxRatePct6,
    taxAmount4,
    total4,
  };
}

export async function previewPosOrder(tx: Transaction, companyId: number, input: Partial<PosCheckoutInput>) {
  const orderDate = input.orderDate ? assertIsoDate(input.orderDate, 'orderDate') : todayIsoDate();
  const calc = await computePosPricing(tx, companyId, orderDate, {
    lines: input.lines || [],
    taxRate: input.taxRate,
    isTaxExempt: input.isTaxExempt,
    promoCode: input.promoCode,
    promoId: input.promoId,
    referralCode: input.referralCode,
    customerId: input.customerId ?? null,
    branchId: input.branchId ?? null,
    warehouseId: input.warehouseId ?? null,
  });

  return {
    grossSubtotal: toMoneyNumber(calc.grossSubtotal4),
    promoApplied: calc.promoMatch
      ? { id: calc.promoMatch.promotionId, code: calc.promoMatch.code, name: calc.promoMatch.name }
      : null,
    promoDiscount: toMoneyNumber(calc.promoDiscount4),
    referralApplied: calc.referralMatch
      ? {
          id: calc.referralMatch.referralCodeId,
          code: calc.referralMatch.code,
          referrerName: calc.referralMatch.referrerName,
          rewardAmount: toMoneyNumber(calc.referralMatch.referrerReward4),
        }
      : null,
    referralDiscount: toMoneyNumber(calc.referralDiscount4),
    totalDiscount: toMoneyNumber(calc.totalDiscount4),
    netSubtotal: toMoneyNumber(calc.netSubtotal4),
    taxAmount: toMoneyNumber(calc.taxAmount4),
    total: toMoneyNumber(calc.total4),
    lines: calc.preparedLines.map(l => ({
      itemId: l.itemId,
      variantId: l.variantId,
      description: l.description,
      quantity: Number(formatDecimal6(l.quantity6)),
      resolvedPrice: toMoneyNumber(l.rate4),
      listPrice: l.listPrice,
      grossAmount: toMoneyNumber(l.grossAmount4),
      appliedPriceSource: l.appliedPriceSource,
      appliedRuleName: l.appliedRuleName,
      appliedDiscountPct: l.appliedDiscountPct,
      nextTierBreak: l.nextTierBreak,
    })),
  };
}

async function resolveOrCreateWalkInCustomer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  walkInName?: string | null,
  walkInPhone?: string | null
): Promise<{ id: number; company_name: string; phone: string | null; credit_limit: string | null; balance: string; is_tax_exempt: boolean; terms_label: string }> {
  const targetName = walkInName?.trim() || 'Walk-In Cash Customer';
  const existing = await tx.query<any>(
    `SELECT id, company_name, phone, credit_limit::text, balance::text, is_tax_exempt, terms_label
       FROM customers
      WHERE company_id = $1 AND (LOWER(company_name) = LOWER($2) OR LOWER(name) = LOWER($2))
      LIMIT 1 FOR UPDATE`,
    [companyId, targetName]
  );
  if (existing.rows.length > 0) {
    if (walkInPhone?.trim() && !existing.rows[0].phone) {
      await tx.query(`UPDATE customers SET phone = $3 WHERE company_id = $1 AND id = $2`, [
        companyId,
        Number(existing.rows[0].id),
        walkInPhone.trim(),
      ]);
      existing.rows[0].phone = walkInPhone.trim();
    }
    return existing.rows[0];
  }

  const ins = await tx.query<any>(
    `INSERT INTO customers (
       company_id, customer_type, name, company_name, phone, terms_label, is_tax_exempt, is_active
     ) VALUES ($1, 'individual', $2, $2, $3, 'Due on receipt', FALSE, TRUE)
     RETURNING id, company_name, phone, credit_limit::text, balance::text, is_tax_exempt, terms_label`,
    [companyId, targetName, walkInPhone?.trim() || null]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'POS_WALKIN_CUSTOMER_CREATED',
    tableName: 'customers',
    recordId: Number(ins.rows[0].id),
    newValues: { name: targetName },
  });

  return ins.rows[0];
}

export async function checkoutPosOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: PosCheckoutInput
) {
  const idem = await checkRouteIdempotency<{ order: any }>(tx, companyId, 'pos_checkout', input.idempotencyKey, input);
  if (idem.hit) return { order: idem.response.order, idempotentReplay: true };

  const smartAccts = await resolveSmartOpsAccounts(tx, companyId, actor);
  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const orderDate = input.orderDate ? assertIsoDate(input.orderDate, 'orderDate') : todayIsoDate();
  await assertPeriodOpenForDate(tx, companyId, orderDate);

  const { settings: masterSettings } = await readMasterSettingsBundle(tx, companyId);
  const acceptedMethods = masterSettings.paymentDetails.acceptedMethods;
  if (input.tenderMode === 'split' && !masterSettings.salesPos.allowSplitPayments) {
    throw new AccountingError(403, 'Split tender payments are disabled in Master Settings', 'SPLIT_TENDER_DISABLED');
  }
  const tenderModeAllowed =
    input.tenderMode === 'split' ||
    (input.tenderMode === 'cash' && acceptedMethods.cash) ||
    (input.tenderMode === 'mobile_money' && acceptedMethods.mobile_money) ||
    (input.tenderMode === 'card' && acceptedMethods.card) ||
    (input.tenderMode === 'bank_transfer' && acceptedMethods.bank_transfer) ||
    (input.tenderMode === 'on_account' && acceptedMethods.on_account && masterSettings.transactionPolicies.allowCreditSales);
  if (!tenderModeAllowed) {
    throw new AccountingError(403, `Tender mode '${input.tenderMode}' is disabled in Master Settings`, 'TENDER_MODE_DISABLED');
  }

  // Resolve customer
  let customer: {
    id: number;
    company_name: string;
    phone: string | null;
    credit_limit: string | null;
    balance: string;
    is_tax_exempt: boolean;
    terms_label: string;
  };
  if (input.customerId) {
    const cRes = await tx.query<any>(
      `SELECT id, company_name, phone, credit_limit::text, balance::text, is_tax_exempt, terms_label
         FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, Number(input.customerId)]
    );
    if (cRes.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
    customer = cRes.rows[0];
  } else {
    customer = await resolveOrCreateWalkInCustomer(
      tx,
      companyId,
      actor,
      input.walkInCustomerName?.trim() || masterSettings.salesPos.defaultWalkInName,
      input.walkInCustomerPhone
    );
  }
  const customerId = Number(customer.id);

  const isTaxExempt = input.isTaxExempt !== undefined ? Boolean(input.isTaxExempt) : Boolean(customer.is_tax_exempt);
  const pricing = await computePosPricing(tx, companyId, orderDate, {
    lines: input.lines,
    taxRate: input.taxRate,
    isTaxExempt,
    promoCode: input.promoCode,
    promoId: input.promoId,
    referralCode: input.referralCode,
    customerId,
    orderRef: null,
    branchId: input.branchId ?? null,
    warehouseId: input.warehouseId ?? null,
  });

  if (pricing.total4 <= 0n) {
    throw new AccountingError(400, 'POS order total must be greater than zero', 'ZERO_POS_ORDER');
  }

  const isOnAccount = input.tenderMode === 'on_account';
  if (isOnAccount && customer.credit_limit !== null) {
    const limit4 = parseDecimal4(customer.credit_limit);
    const nextAr4 = parseDecimal4(customer.balance) + pricing.total4;
    if (nextAr4 > limit4) {
      throw new AccountingError(
        409,
        `Sale exceeds ${customer.company_name}'s credit limit (${formatDecimal4(limit4)})`,
        'CREDIT_LIMIT_EXCEEDED'
      );
    }
  }

  // Build tender legs
  const defaultAccountForMethod = (method: PosTenderInput['tenderMethod']): number => {
    if (method === 'Cash') return smartAccts.cashDrawer1050;
    if (method === 'Mobile Money' || method === 'Card') return smartAccts.mobileClearing1030;
    if (method === 'Bank Transfer') return smartAccts.bank1010;
    return smartAccts.ar1100;
  };

  let tenderLegs: Array<{
    tenderMethod: PosTenderInput['tenderMethod'];
    depositAccountId: number;
    accountType: string;
    amount4: bigint;
    referenceNumber: string | null;
  }> = [];

  if (isOnAccount) {
    tenderLegs.push({
      tenderMethod: 'On Account',
      depositAccountId: smartAccts.ar1100,
      accountType: 'AccountsReceivable',
      amount4: pricing.total4,
      referenceNumber: null,
    });
  } else if (input.tenderMode === 'split' && Array.isArray(input.tenders) && input.tenders.length > 0) {
    let sumTenders4 = 0n;
    for (const rawT of input.tenders) {
      const amt4 = parseDecimal4(rawT.amount);
      if (amt4 <= 0n) continue;
      const requestedAcctId =
        rawT.depositAccountId !== undefined && rawT.depositAccountId !== null
          ? rawT.depositAccountId
          : defaultAccountForMethod(rawT.tenderMethod);
      const resolvedAcct = await resolveEligibleFinancialAccount(tx, companyId, requestedAcctId, {
        allowUndeposited: true,
        allowCreditCard: false,
        fieldLabel: `Tender account for ${rawT.tenderMethod}`,
      });
      sumTenders4 += amt4;
      tenderLegs.push({
        tenderMethod: rawT.tenderMethod,
        depositAccountId: resolvedAcct.id,
        accountType: resolvedAcct.accountType,
        amount4: amt4,
        referenceNumber: rawT.referenceNumber?.trim() || null,
      });
    }
    if (sumTenders4 !== pricing.total4) {
      throw new AccountingError(
        400,
        `Split tender total (${formatDecimal4(sumTenders4)}) must equal POS order total (${formatDecimal4(pricing.total4)})`,
        'TENDER_MISMATCH'
      );
    }
  } else {
    const methodMap: Record<string, PosTenderInput['tenderMethod']> = {
      cash: 'Cash',
      mobile_money: 'Mobile Money',
      card: 'Card',
      bank_transfer: 'Bank Transfer',
    };
    const method = methodMap[input.tenderMode] || 'Cash';
    const requestedAcctId =
      input.depositToAccountId !== undefined && input.depositToAccountId !== null
        ? input.depositToAccountId
        : defaultAccountForMethod(method);
    const resolvedAcct = await resolveEligibleFinancialAccount(tx, companyId, requestedAcctId, {
      allowUndeposited: true,
      allowCreditCard: false,
      fieldLabel: 'Deposit account',
    });
    tenderLegs.push({
      tenderMethod: method,
      depositAccountId: resolvedAcct.id,
      accountType: resolvedAcct.accountType,
      amount4: pricing.total4,
      referenceNumber: input.tenders?.[0]?.referenceNumber?.trim() || null,
    });
  }

  const amountTendered4 =
    input.amountTendered !== undefined && input.amountTendered !== null && input.amountTendered !== ''
      ? parseDecimal4(input.amountTendered)
      : isOnAccount
      ? 0n
      : pricing.total4;
  if (!isOnAccount && input.tenderMode === 'cash' && amountTendered4 < pricing.total4) {
    throw new AccountingError(400, 'Cash tendered cannot be less than the order total', 'INSUFFICIENT_TENDER');
  }
  const changeDue4 = !isOnAccount && amountTendered4 > pricing.total4 ? amountTendered4 - pricing.total4 : 0n;

  // Generate invoice number & POS receipt number
  const receiptNumber = await generateNextDocNumber(tx, companyId, 'pos_orders', 'receipt_number', 'POS');
  const invoiceNumber = receiptNumber;

  const isSalesReceipt = !isOnAccount;
  const primaryDepositAcctId = isSalesReceipt ? tenderLegs[0].depositAccountId : null;

  const invIns = await tx.query<{ id: number }>(
    `INSERT INTO invoices (
       company_id, invoice_number, customer_id, invoice_date, due_date, terms_label,
       status, is_sales_receipt, is_tax_exempt, subtotal, tax_rate, tax_amount, total, total_cost,
       amount_paid, balance_due, notes, currency_code, exchange_rate, foreign_total, foreign_balance_due, deposit_to_account_id
     ) VALUES (
       $1, $2, $3, $4::DATE, $4::DATE, $5,
       $6, $7, $8, $9::NUMERIC(19,4), $10::NUMERIC(9,6), $11::NUMERIC(19,4), $12::NUMERIC(19,4), 0.0000,
       $13::NUMERIC(19,4), $14::NUMERIC(19,4), $15, $16, 1.000000, $12::NUMERIC(19,4), $14::NUMERIC(19,4), $17
     ) RETURNING id`,
    [
      companyId,
      invoiceNumber,
      customerId,
      orderDate,
      isSalesReceipt ? 'POS Immediate' : customer.terms_label || 'Net 30',
      isSalesReceipt ? 'paid' : 'sent',
      isSalesReceipt,
      isTaxExempt,
      formatDecimal4(pricing.netSubtotal4),
      formatDecimal6(pricing.taxRatePct6),
      formatDecimal4(pricing.taxAmount4),
      formatDecimal4(pricing.total4),
      formatDecimal4(isSalesReceipt ? pricing.total4 : 0n),
      formatDecimal4(isSalesReceipt ? 0n : pricing.total4),
      input.notes?.trim() || `POS Checkout ${receiptNumber}`,
      ctx.baseCurrency,
      primaryDepositAcctId,
    ]
  );
  const invoiceId = Number(invIns.rows[0].id);

  // Process lines, consume inventory & build Gross Revenue / COGS / Inventory GL maps
  const grossRevenueByAcct = new Map<number, bigint>();
  const cogsByAcct = new Map<number, bigint>();
  const invCreditByAcct = new Map<number, bigint>();
  let totalCost4 = 0n;

  for (let i = 0; i < pricing.preparedLines.length; i++) {
    const l = pricing.preparedLines[i];
    let incomeAcctId = l.incomeAccountId || smartAccts.revenue4000;
    let unitCost6 = 0n;
    let lineTotalCost4 = 0n;

    if (l.itemId) {
      const consumed = await consumeLineInventory(
        tx,
        companyId,
        isSalesReceipt ? 'sales_receipt' : 'invoice',
        invoiceId,
        {
          itemId: l.itemId,
          variantId: l.variantId,
          quantity6: l.quantity6,
          explicitUnitCost6: 0n,
        }
      );
      incomeAcctId = consumed.incomeAccountId;
      unitCost6 = consumed.lineUnitCost6;
      lineTotalCost4 = consumed.lineTotalCost4;
      if (consumed.inventoryCredit4 > 0n) {
        cogsByAcct.set(consumed.cogsAccountId, (cogsByAcct.get(consumed.cogsAccountId) ?? 0n) + consumed.inventoryCredit4);
        invCreditByAcct.set(consumed.assetAccountId, (invCreditByAcct.get(consumed.assetAccountId) ?? 0n) + consumed.inventoryCredit4);
      }
    }

    totalCost4 += lineTotalCost4;
    grossRevenueByAcct.set(incomeAcctId, (grossRevenueByAcct.get(incomeAcctId) ?? 0n) + l.grossAmount4);

    const netRate4 = l.quantity6 > 0n ? divRoundBigInt(l.netAmount4 * 1000000n, l.quantity6, ctx.roundingMode) : l.rate4;
    const unitCostAtSale4 =
      unitCost6 > 0n
        ? divRoundBigInt(unitCost6, 100n, ctx.roundingMode)
        : l.resolvedUnitCost !== null
        ? parseDecimal4(l.resolvedUnitCost)
        : null;
    const grossProfitAtSale4 =
      lineTotalCost4 > 0n
        ? l.netAmount4 - lineTotalCost4
        : unitCostAtSale4 !== null && unitCostAtSale4 > 0n
        ? l.netAmount4 - multiplyQty6ByRate4(l.quantity6, unitCostAtSale4, ctx.roundingMode)
        : null;
    const grossMarginAtSale =
      grossProfitAtSale4 !== null && l.netAmount4 > 0n
        ? computeProfitMetrics4(l.netAmount4, l.netAmount4 - grossProfitAtSale4).grossMarginPct
        : null;
    await tx.query(
      `INSERT INTO invoice_lines (
         company_id, invoice_id, line_order, item_id, variant_id, variant_name, description,
         quantity, rate, amount, unit_cost, total_cost, taxable,
         list_price, applied_price_list_id, applied_pricing_rule_id,
         applied_price_source, applied_rule_name, applied_discount_pct,
         applied_adjustment_amount, applied_adjustment_pct,
         unit_cost_at_sale, gross_profit_at_sale, gross_margin_at_sale
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8::NUMERIC(19,6), $9::NUMERIC(19,4), $10::NUMERIC(19,4), $11::NUMERIC(19,6), $12::NUMERIC(19,4), $13,
         $14::NUMERIC(19,4), $15, $16, $17, $18, $19::NUMERIC(9,4),
         $20::NUMERIC(19,4), $21::NUMERIC(9,4),
         $22::NUMERIC(19,4), $23::NUMERIC(19,4), $24::NUMERIC(9,4)
       )`,
      [
        companyId,
        invoiceId,
        i + 1,
        l.itemId,
        l.variantId,
        l.variantName,
        l.description,
        formatDecimal6(l.quantity6),
        formatDecimal4(netRate4),
        formatDecimal4(l.netAmount4),
        formatDecimal6(unitCost6),
        formatDecimal4(lineTotalCost4),
        l.taxable,
        l.listPrice !== null ? formatDecimal4(parseDecimal4(l.listPrice)) : null,
        l.appliedPriceListId,
        l.appliedPricingRuleId,
        l.appliedPriceSource,
        l.appliedRuleName,
        l.appliedDiscountPct !== null ? l.appliedDiscountPct : null,
        l.appliedAdjustmentAmount !== null ? formatDecimal4(parseDecimal4(l.appliedAdjustmentAmount)) : null,
        l.appliedAdjustmentPct !== null ? l.appliedAdjustmentPct : null,
        unitCostAtSale4 !== null ? formatDecimal4(unitCostAtSale4) : null,
        grossProfitAtSale4 !== null ? formatDecimal4(grossProfitAtSale4) : null,
        grossMarginAtSale,
      ]
    );
  }

  await tx.query(
    `UPDATE invoices SET total_cost = $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId, formatDecimal4(totalCost4)]
  );

  // Build balanced Double-Entry Journal for POS Sale
  const jeLines: JournalLineInput[] = [];
  for (const t of tenderLegs) {
    jeLines.push({
      accountId: t.depositAccountId,
      debit: formatDecimal4(t.amount4),
      credit: '0.0000',
      description: `POS ${t.tenderMethod} — ${receiptNumber}`,
      partyType: 'customer',
      partyId: customerId,
    });
  }

  if (pricing.promoDiscount4 > 0n) {
    jeLines.push({
      accountId: pricing.promoMatch?.discountAccountId || smartAccts.salesDiscounts4100,
      debit: formatDecimal4(pricing.promoDiscount4),
      credit: '0.0000',
      description: `Promo Discount (${pricing.promoMatch?.code}) — ${receiptNumber}`,
      partyType: 'customer',
      partyId: customerId,
    });
  }

  if (pricing.referralDiscount4 > 0n) {
    jeLines.push({
      accountId: smartAccts.salesDiscounts4100,
      debit: formatDecimal4(pricing.referralDiscount4),
      credit: '0.0000',
      description: `Referral Discount (${pricing.referralMatch?.code}) — ${receiptNumber}`,
      partyType: 'customer',
      partyId: customerId,
    });
  }

  for (const [acctId, amt4] of grossRevenueByAcct.entries()) {
    if (amt4 > 0n) {
      jeLines.push({
        accountId: acctId,
        debit: '0.0000',
        credit: formatDecimal4(amt4),
        description: `POS Gross Sales Revenue — ${receiptNumber}`,
        partyType: 'customer',
        partyId: customerId,
      });
    }
  }

  if (pricing.taxAmount4 > 0n) {
    jeLines.push({
      accountId: smartAccts.salesTax2200,
      debit: '0.0000',
      credit: formatDecimal4(pricing.taxAmount4),
      description: `POS Sales Tax Payable — ${receiptNumber}`,
    });
  }

  for (const [cogsAcct, amt4] of cogsByAcct.entries()) {
    if (amt4 > 0n) {
      jeLines.push({
        accountId: cogsAcct,
        debit: formatDecimal4(amt4),
        credit: '0.0000',
        description: `POS COGS — ${receiptNumber}`,
      });
    }
  }

  for (const [invAcct, amt4] of invCreditByAcct.entries()) {
    if (amt4 > 0n) {
      jeLines.push({
        accountId: invAcct,
        debit: '0.0000',
        credit: formatDecimal4(amt4),
        description: `POS Inventory Issued — ${receiptNumber}`,
      });
    }
  }

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate: orderDate,
    description: `POS Sale ${receiptNumber} — ${customer.company_name}`,
    reference: receiptNumber,
    sourceType: 'pos_sale',
    sourceId: invoiceId,
    idempotencyKey: `pos-je-${companyId}-${receiptNumber}`,
    lines: jeLines,
  });

  await tx.query(`UPDATE invoices SET journal_txn_id = $3 WHERE company_id = $1 AND id = $2`, [
    companyId,
    invoiceId,
    postedJe.transaction.id,
  ]);

  // Insert POS Order header
  const posIns = await tx.query<{ id: number }>(
    `INSERT INTO pos_orders (
       company_id, receipt_number, invoice_id, customer_id, order_date,
       gross_subtotal, promo_id, promo_code, promo_discount,
       referral_code_id, referral_discount, total_discount, net_subtotal,
       tax_rate, tax_amount, total, tender_mode, amount_tendered, change_due,
       deposit_to_account_id, journal_txn_id, status, notes, created_by, shift_id
     ) VALUES (
       $1, $2, $3, $4, $5::DATE,
       $6::NUMERIC(19,4), $7, $8, $9::NUMERIC(19,4),
       $10, $11::NUMERIC(19,4), $12::NUMERIC(19,4), $13::NUMERIC(19,4),
       $14::NUMERIC(9,6), $15::NUMERIC(19,4), $16::NUMERIC(19,4), $17, $18::NUMERIC(19,4), $19::NUMERIC(19,4),
       $20, $21, $22, $23, $24, $25
     ) RETURNING id`,
    [
      companyId,
      receiptNumber,
      invoiceId,
      customerId,
      orderDate,
      formatDecimal4(pricing.grossSubtotal4),
      pricing.promoMatch ? pricing.promoMatch.promotionId : null,
      pricing.promoMatch ? pricing.promoMatch.code : null,
      formatDecimal4(pricing.promoDiscount4),
      pricing.referralMatch ? pricing.referralMatch.referralCodeId : null,
      formatDecimal4(pricing.referralDiscount4),
      formatDecimal4(pricing.totalDiscount4),
      formatDecimal4(pricing.netSubtotal4),
      formatDecimal6(pricing.taxRatePct6),
      formatDecimal4(pricing.taxAmount4),
      formatDecimal4(pricing.total4),
      input.tenderMode,
      formatDecimal4(amountTendered4),
      formatDecimal4(changeDue4),
      tenderLegs[0].depositAccountId,
      postedJe.transaction.id,
      isOnAccount ? 'on_account' : 'completed',
      input.notes?.trim() || null,
      actor.userId,
      (await getCurrentUserShift(tx, companyId, actor.userId))?.id ?? null,
    ]
  );
  const posOrderId = Number(posIns.rows[0].id);

  // Record tender legs & bank register transactions for Bank accounts
  for (const t of tenderLegs) {
    let bankTxnId: number | null = null;
    if (t.accountType === 'Bank') {
      const baRes = await tx.query<{ id: number }>(
        `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
        [companyId, t.depositAccountId]
      );
      const btIns = await tx.query<{ id: number }>(
        `INSERT INTO bank_transactions (
           company_id, account_id, bank_account_id, txn_date, payee, txn_type,
           ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, customer_id, category
         ) VALUES (
           $1, $2, $3, $4::DATE, $5, 'Sales Receipt',
           $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9, $10, $11, 'POS Sales Revenue'
         ) RETURNING id`,
        [
          companyId,
          t.depositAccountId,
          baRes.rows[0] ? Number(baRes.rows[0].id) : null,
          orderDate,
          customer.company_name,
          receiptNumber,
          `POS ${t.tenderMethod}${t.referenceNumber ? ` (${t.referenceNumber})` : ''}`,
          formatDecimal4(t.amount4),
          smartAccts.revenue4000,
          postedJe.transaction.id,
          customerId,
        ]
      );
      bankTxnId = Number(btIns.rows[0].id);
      await tx.query(
        `UPDATE invoices SET deposited_bank_txn_id = COALESCE(deposited_bank_txn_id, $3) WHERE company_id = $1 AND id = $2`,
        [companyId, invoiceId, bankTxnId]
      );
    }

    await tx.query(
      `INSERT INTO pos_order_tenders (
         company_id, pos_order_id, tender_method, deposit_account_id, amount, reference_number, bank_txn_id
       ) VALUES ($1, $2, $3, $4, $5::NUMERIC(19,4), $6, $7)`,
      [
        companyId,
        posOrderId,
        t.tenderMethod,
        t.depositAccountId,
        formatDecimal4(t.amount4),
        t.referenceNumber,
        bankTxnId,
      ]
    );
  }

  // Record promotion redemption
  if (pricing.promoMatch) {
    await tx.query(
      `INSERT INTO promotion_redemptions (
         company_id, promotion_id, pos_order_id, invoice_id, customer_id, discount_amount, order_subtotal
       ) VALUES ($1, $2, $3, $4, $5, $6::NUMERIC(19,4), $7::NUMERIC(19,4))`,
      [
        companyId,
        pricing.promoMatch.promotionId,
        posOrderId,
        invoiceId,
        customerId,
        formatDecimal4(pricing.promoDiscount4),
        formatDecimal4(pricing.netSubtotal4),
      ]
    );
    await tx.query(
      `UPDATE promotions SET usage_count = usage_count + 1 WHERE company_id = $1 AND id = $2`,
      [companyId, pricing.promoMatch.promotionId]
    );
  }

  // Record referral event (pending) + reserve budget exposure (F4-A, U3-B).
  if (pricing.referralMatch) {
    await accrueReferralEventAndJournal(tx, companyId, actor, {
      referralCodeId: pricing.referralMatch.referralCodeId,
      programId: pricing.referralMatch.programId,
      campaignId: pricing.referralMatch.campaignId,
      refereeCustomerId: customerId,
      posOrderId,
      invoiceId,
      qualifyingAmount4: pricing.netSubtotal4,
      refereeDiscount4: pricing.referralDiscount4,
      rewardAmount4: pricing.referralMatch.referrerReward4,
      expenseAccountId: pricing.referralMatch.expenseAccountId,
      liabilityAccountId: pricing.referralMatch.liabilityAccountId,
      txnDate: orderDate,
      reference: receiptNumber,
      notes: `POS referral via ${pricing.referralMatch.code}`,
      status: 'pending',
      method: 'code',
      termsSnapshot: serializeTerms(pricing.referralMatch.terms),
    });
  }

  await recalculateCustomerBalance(tx, companyId, customerId);

  await recordSalesInvoiceContribution(tx, companyId, actor, {
    invoiceId,
    invoiceNumber,
    invoiceDate: orderDate,
    subtotalExclTax: pricing.netSubtotal4,
    customerName: customer.company_name,
    sourceType: 'pos_sale',
    sourceLabel: 'POS Sale',
  });

  // Auto-trigger post_pos_receipt WhatsApp automation if enabled (or requested)
  if (input.sendWhatsAppReceipt || customer.phone) {
    const autoRules = await tx.query<any>(
      `SELECT mr.id, mt.body, comp.name AS company_name, comp.currency_symbol
         FROM marketing_automation_rules mr
         JOIN marketing_templates mt ON mt.company_id = mr.company_id AND mt.id = mr.template_id
         JOIN companies comp ON comp.id = mr.company_id
        WHERE mr.company_id = $1 AND mr.trigger_event = 'post_pos_receipt' AND mr.is_enabled = TRUE
        LIMIT 1`,
      [companyId]
    );
    if (autoRules.rows.length > 0) {
      const rule = autoRules.rows[0];
      const rendered = interpolateTemplate(rule.body, {
        customerName: customer.company_name,
        companyName: rule.company_name,
        receiptNumber,
        total: `${rule.currency_symbol || 'K'} ${toMoneyNumber(pricing.total4).toFixed(2)}`,
      });
      const countryCtx = await getCompanyCountryContext(tx, companyId);
      const normPhone = normalizePhoneToInternational(customer.phone, countryCtx);
      const normalizedRecipient = normPhone.ok ? normPhone.e164 : customer.phone;
      await tx.query(
        `INSERT INTO marketing_messages (
           company_id, rule_id, customer_id, recipient_name, recipient_phone,
           channel, rendered_body, whatsapp_url, status, pos_order_id, sent_at
         ) VALUES ($1, $2, $3, $4, $5, 'whatsapp', $6, $7, 'queued', $8, NULL)`,
        [
          companyId,
          Number(rule.id),
          customerId,
          customer.company_name,
          normalizedRecipient,
          rendered,
          buildWhatsAppUrl(normalizedRecipient, rendered, countryCtx),
          posOrderId,
        ]
      );
      await tx.query(
        `UPDATE marketing_automation_rules SET runs_count = runs_count + 1, last_run_at = NOW() WHERE company_id = $1 AND id = $2`,
        [companyId, Number(rule.id)]
      );
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'POS_ORDER_COMPLETED',
    tableName: 'pos_orders',
    recordId: posOrderId,
    newValues: {
      receiptNumber,
      invoiceId,
      total: formatDecimal4(pricing.total4),
      totalDiscount: formatDecimal4(pricing.totalDiscount4),
      tenderMode: input.tenderMode,
      journalTxnId: postedJe.transaction.id,
    },
  });

  const catalog = await getPosCatalogAndOrders(tx, companyId);
  const created = catalog.recentOrders.find(o => o.id === posOrderId)!;

  await saveRouteIdempotency(
    tx,
    companyId,
    'pos_checkout',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    { order: created },
    actor.userId
  );

  return { order: created, idempotentReplay: false };
}

export async function voidPosOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  posOrderId: number,
  reason?: string
) {
  const poRes = await tx.query<any>(
    `SELECT * FROM pos_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, posOrderId]
  );
  if (poRes.rows.length === 0) throw new AccountingError(404, 'POS order not found');
  const po = poRes.rows[0];
  if (po.status === 'voided') throw new AccountingError(409, 'POS order is already voided');
  if (parseDecimal4(po.refunded_amount ?? 0) > 0n) {
    throw new AccountingError(
      409,
      `POS order ${po.receipt_number} already has recorded refunds (${po.refunded_amount}); complete a refund instead of voiding.`,
      'POS_ORDER_HAS_REFUNDS'
    );
  }

  let reversalJournalId: number | null = null;
  if (po.journal_txn_id) {
    const revJe = await reverseJournalEntry(tx, companyId, actor, Number(po.journal_txn_id), {
      reason: reason || `Void POS Order ${po.receipt_number}`,
    });
    reversalJournalId = revJe?.reversal?.id ?? null;
  }

  // Void linked bank transactions
  await tx.query(
    `UPDATE bank_transactions SET status = 'voided'
      WHERE company_id = $1 AND journal_txn_id = $2`,
    [companyId, po.journal_txn_id]
  );

  // Restore the costed FIFO layers consumed by this sale.
  if (po.invoice_id) {
    for (const st of ['invoice', 'sales_receipt'] as const) {
      await reverseLotAllocationsForSource(tx, companyId, actor, {
        sourceType: st,
        sourceId: Number(po.invoice_id),
        reason: 'POS order void',
      });
    }
  }

  // Restore inventory movements
  const movs = await tx.query<any>(
    `SELECT id, item_id, variant_id, quantity_delta::text, unit_cost::text
       FROM inventory_movements
      WHERE company_id = $1
        AND source_type IN ('invoice', 'sales_receipt')
        AND source_id = $2
        AND reverses_movement_id IS NULL`,
    [companyId, Number(po.invoice_id)]
  );
  for (const m of movs.rows) {
    const restoreQty6 = -parseDecimal6(m.quantity_delta);
    const itRes = await tx.query<{ on_hand: string; item_type: string; is_stock_managed: boolean }>(
      `SELECT on_hand::text, item_type, COALESCE(is_stock_managed, FALSE) AS is_stock_managed
         FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, Number(m.item_id)]
    );
    if (itRes.rows.length > 0 && isStockManagedCategory(itRes.rows[0].item_type, itRes.rows[0].is_stock_managed)) {
      const nextBal6 = parseDecimal6(itRes.rows[0].on_hand) + restoreQty6;
      await tx.query(`UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`, [
        companyId,
        Number(m.item_id),
        formatDecimal6(nextBal6),
      ]);
      if (m.variant_id) {
        const vRes = await tx.query<{ on_hand: string }>(
          `SELECT on_hand::text FROM item_variants WHERE company_id = $1 AND id = $2 FOR UPDATE`,
          [companyId, Number(m.variant_id)]
        );
        if (vRes.rows.length > 0) {
          const nextVBal6 = parseDecimal6(vRes.rows[0].on_hand) + restoreQty6;
          await tx.query(`UPDATE item_variants SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`, [
            companyId,
            Number(m.variant_id),
            formatDecimal6(nextVBal6),
          ]);
        }
      }
      await tx.query(
        `INSERT INTO inventory_movements (
           company_id, item_id, variant_id, movement_type, quantity_delta, unit_cost,
           balance_qty, balance_avg_cost, source_type, source_id, reverses_movement_id
         ) VALUES ($1, $2, $3, 'void', $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,6), $5::NUMERIC(19,6), 'sales_receipt', $7, $8)`,
        [
          companyId,
          Number(m.item_id),
          m.variant_id ? Number(m.variant_id) : null,
          formatDecimal6(restoreQty6),
          m.unit_cost,
          formatDecimal6(nextBal6),
          Number(po.invoice_id),
          Number(m.id),
        ]
      );
    }
  }

  await tx.query(`UPDATE invoices SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
    companyId,
    Number(po.invoice_id),
  ]);
  await tx.query(`UPDATE pos_orders SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
    companyId,
    posOrderId,
  ]);
  if (po.invoice_id) {
    await reverseSalesInvoiceContribution(tx, companyId, actor, {
      invoiceId: Number(po.invoice_id),
      invoiceNumber: po.receipt_number,
      reason,
    });
  }

  if (po.promo_id) {
    await tx.query(
      `UPDATE promotions SET usage_count = GREATEST(0, usage_count - 1) WHERE company_id = $1 AND id = $2`,
      [companyId, Number(po.promo_id)]
    );
  }

  // Void referral event(s) and reverse any reward already credited.
  const refEvs = await tx.query<any>(
    `SELECT * FROM referral_events WHERE company_id = $1 AND pos_order_id = $2 AND status <> 'voided' FOR UPDATE`,
    [companyId, posOrderId]
  );
  for (const rev of refEvs.rows) {
    if (rev.status === 'credited' && rev.wallet_txn_id != null) {
      // Reverse the wallet-credited reward (creates a referenced reversal event).
      await reverseReferralReward(tx, companyId, actor, {
        eventId: Number(rev.id),
        reason: `Void POS Order ${po.receipt_number}`,
      });
      await tx.query(`UPDATE referral_events SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
        companyId,
        Number(rev.id),
      ]);
      await tx.query(
        `UPDATE referral_codes
            SET conversions_count = GREATEST(0, conversions_count - 1),
                total_referred_revenue = GREATEST(0, total_referred_revenue - $3::NUMERIC(19,4))
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(rev.referral_code_id), rev.qualifying_amount]
      );
      continue;
    }

    // Release any pending budget reservation.
    if (rev.reservation_id != null) {
      try {
        await releaseReservation(tx, companyId, Number(rev.reservation_id));
      } catch {
        // reservation already released/qualified — ignore
      }
    }

    // Legacy accrual journal (pre-wallet events) still needs reversal.
    if (rev.accrual_journal_txn_id && !rev.payout_journal_txn_id) {
      await reverseJournalEntry(tx, companyId, actor, Number(rev.accrual_journal_txn_id), {
        reason: `Void POS Order ${po.receipt_number}`,
      });
    }
    await tx.query(`UPDATE referral_events SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
      companyId,
      Number(rev.id),
    ]);
    await tx.query(
      `UPDATE referral_codes
          SET conversions_count = GREATEST(0, conversions_count - 1),
              total_referred_revenue = GREATEST(0, total_referred_revenue - $3::NUMERIC(19,4)),
              total_rewards_earned = GREATEST(0, total_rewards_earned - $4::NUMERIC(19,4)),
              reward_balance = GREATEST(0, reward_balance - $4::NUMERIC(19,4))
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(rev.referral_code_id), rev.qualifying_amount, rev.reward_amount]
    );
  }

  await recalculateCustomerBalance(tx, companyId, Number(po.customer_id));

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'POS_ORDER_VOIDED',
    tableName: 'pos_orders',
    recordId: posOrderId,
    newValues: { receiptNumber: po.receipt_number, reason },
  });

  return { voided: true, posOrderId, receiptNumber: po.receipt_number, reversalJournalId };
}

// ============================================================================
// PHASE 1: POS GOVERNANCE — Shift Management, Barcode, Suspended Sales, Split Payments
// ============================================================================

export interface PosShiftInput {
  openingFloat?: string | number;
  notes?: string | null;
}

export interface PosShiftCloseInput {
  actualCash: string | number;
  notes?: string | null;
  /** Set by the route only when the actor holds `pos:manage_shifts`. */
  allowOtherCashier?: boolean;
}

export interface PosSuspendInput {
  posOrderId: number;
  notes?: string | null;
  /** Client-generated token so a refresh/restart re-sends the same park id. */
  suspendId?: string | null;
}

export interface PosResumeInput {
  suspendedSaleId: number;
}

export interface PosBarcodeLookupResult {
  found: boolean;
  item?: {
    id: number;
    sku: string | null;
    name: string;
    itemType: string;
    description: string | null;
    unitCost: number;
    salesPrice: number;
    onHand: number;
    reservedQty: number;
    usageUnit: string | null;
    isTaxable: boolean;
    incomeAccountId: number;
    barcode: string;
  };
  error?: string;
}

export interface PosShiftSummary {
  id: number;
  cashierId: number;
  cashierName: string;
  openedAt: string;
  closedAt: string | null;
  openingFloat: number;
  closingFloat: number | null;
  cashIn: number;
  cashOut: number;
  cashRefunds: number;
  cashDeposits: number;
  expectedCash: number | null;
  actualCash: number | null;
  variance: number | null;
  status: string;
  notes: string | null;
  transactionCount: number;
  totalSales: number;
  cashSales: number;
  cardSales: number;
  mobileMoneySales: number;
  otherSales: number;
}

export type PosCashMovementType =
  | 'cash_in'
  | 'cash_out'
  | 'paid_in'
  | 'paid_out'
  | 'deposit';

export interface PosCashMovementInput {
  movementType: PosCashMovementType;
  amount: string | number;
  reason?: string | null;
}

export interface PosCashMovement {
  id: number;
  companyId: number;
  shiftId: number;
  movementType: PosCashMovementType;
  amount: number;
  reason: string | null;
  performedBy: number;
  createdAt: string;
}

function mapPosCashMovement(r: any): PosCashMovement {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    shiftId: Number(r.shift_id),
    movementType: r.movement_type,
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    reason: r.reason ?? null,
    performedBy: Number(r.performed_by),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  };
}

/**
 * Record a cash-drawer movement (cash-in, cash-out, paid-in/out, deposit)
 * against an open shift. Only the shift owner may record movements.
 */
export async function recordPosCashMovement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  shiftId: number,
  input: PosCashMovementInput
): Promise<PosCashMovement> {
  const allowed: PosCashMovementType[] = ['cash_in', 'cash_out', 'paid_in', 'paid_out', 'deposit'];
  if (!allowed.includes(input.movementType)) {
    throw new AccountingError(400, 'Invalid cash movement type', 'INVALID_CASH_MOVEMENT_TYPE');
  }

  const shiftRes = await tx.query<any>(
    `SELECT id, status, cashier_id FROM pos_shifts
      WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, shiftId]
  );
  if (shiftRes.rows.length === 0) {
    throw new AccountingError(404, 'Shift not found', 'SHIFT_NOT_FOUND');
  }
  const shift = shiftRes.rows[0];
  if (shift.status !== 'open') {
    throw new AccountingError(400, 'Shift is not open', 'SHIFT_NOT_OPEN');
  }
  if (Number(shift.cashier_id) !== actor.userId) {
    throw new AccountingError(
      403,
      'Only the shift owner may record cash movements',
      'SHIFT_FORBIDDEN'
    );
  }

  const amount = parseDecimal4(input.amount);
  if (amount <= 0n) {
    throw new AccountingError(400, 'amount must be greater than zero', 'INVALID_AMOUNT');
  }

  const ins = await tx.query<any>(
    `INSERT INTO pos_cash_movements (company_id, shift_id, movement_type, amount, reason, performed_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [companyId, shiftId, input.movementType, formatDecimal4(amount), input.reason || null, actor.userId]
  );
  const row = ins.rows[0];

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'POS_CASH_MOVEMENT',
    tableName: 'pos_cash_movements',
    recordId: Number(row.id),
    newValues: {
      shiftId,
      movementType: input.movementType,
      amount: formatDecimal4(amount),
      reason: input.reason || null,
    },
  });

  return mapPosCashMovement(row);
}

/** List cash-drawer movements for a shift, oldest first. */
export async function listPosCashMovements(
  tx: Transaction,
  companyId: number,
  shiftId: number
): Promise<PosCashMovement[]> {
  const res = await tx.query<any>(
    `SELECT * FROM pos_cash_movements
      WHERE company_id = $1 AND shift_id = $2
      ORDER BY created_at ASC, id ASC`,
    [companyId, shiftId]
  );
  return res.rows.map(mapPosCashMovement);
}

/**
 * Open a new POS shift for a cashier.
 * Sets opening float and initializes cash drawer.
 */
export async function openPosShift(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: PosShiftInput
): Promise<{ shift: PosShiftSummary }> {
  const cashierId = actor.userId;
  const openingFloat4 = input.openingFloat != null ? parseDecimal4(input.openingFloat) : 0n;

  // Check if cashier already has an open shift
  const openShiftRes = await tx.query<{ id: number }>(
    `SELECT id FROM pos_shifts WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' LIMIT 1`,
    [companyId, cashierId]
  );
  if (openShiftRes.rows.length > 0) {
    throw new AccountingError(409, 'Cashier already has an open shift', 'SHIFT_ALREADY_OPEN');
  }

  await assertCanOpenPosShift(tx, companyId);

  const shiftIns = await tx.query<{ id: number }>(
    `INSERT INTO pos_shifts (company_id, cashier_id, opening_float, status)
     VALUES ($1, $2, $3::NUMERIC(12,2), 'open')
     RETURNING id`,
    [companyId, cashierId, formatDecimal4(openingFloat4)]
  );
  const shiftId = Number(shiftIns.rows[0].id);

  // Log audit
  await tx.query(
    `INSERT INTO pos_shift_audit (company_id, shift_id, action, performed_by, details)
     VALUES ($1, $2, 'opened', $3, $4)`,
    [companyId, shiftId, actor.userId, JSON.stringify({ openingFloat: formatDecimal4(openingFloat4), notes: input.notes || null })]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'POS_SHIFT_OPENED',
    tableName: 'pos_shifts',
    recordId: shiftId,
    newValues: { openingFloat: formatDecimal4(openingFloat4), cashierId },
  });

  const shift = await getPosShiftSummary(tx, companyId, shiftId);
  return { shift };
}

/**
 * Close a POS shift and reconcile cash.
 * Computes expected cash = opening float + cash sales + cash in - refunds - cash out - deposits.
 * Records variance and closes the shift.
 */
export async function closePosShift(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  shiftId: number,
  input: PosShiftCloseInput
): Promise<{ shift: PosShiftSummary; variance: number; varianceStatus: 'balanced' | 'over' | 'short' }> {
  // Verify shift exists and is open.
  const shiftRes = await tx.query<any>(
    `SELECT id, cashier_id, status, opening_float, opened_at, closed_at
       FROM pos_shifts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, shiftId]
  );
  if (shiftRes.rows.length === 0) {
    throw new AccountingError(404, 'POS shift not found', 'SHIFT_NOT_FOUND');
  }
  const shift = shiftRes.rows[0];
  if (shift.status !== 'open') {
    throw new AccountingError(409, 'POS shift is already closed', 'SHIFT_ALREADY_CLOSED');
  }
  const isOverride =
    Number(shift.cashier_id) !== actor.userId && input.allowOtherCashier === true;
  if (Number(shift.cashier_id) !== actor.userId && !isOverride) {
    throw new AccountingError(403, 'Only the shift owner can close this shift', 'SHIFT_NOT_OWNER');
  }

  const actualCash4 = parseDecimal4(input.actualCash);

  // Cash tender legs for completed sales in THIS shift (not a time window).
  const tenderRes = await tx.query<{ tender_method: string; amount: string }>(
    `SELECT t.tender_method, COALESCE(SUM(t.amount), 0)::text AS amount
       FROM pos_order_tenders t
       JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
      WHERE t.company_id = $1 AND o.shift_id = $2 AND o.status = 'completed'
      GROUP BY t.tender_method`,
    [companyId, shiftId]
  );
  const tenderMap = sumTendersByMethod(tenderRes.rows);

  // Cash tendered on ALL orders that were rung up (completed + later voided),
  // so a refund can be subtracted without double-counting.
  const cashGrossRes = await tx.query<{ amount: string }>(
    `SELECT COALESCE(SUM(t.amount), 0)::text AS amount
       FROM pos_order_tenders t
       JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
      WHERE t.company_id = $1 AND o.shift_id = $2 AND o.status IN ('completed', 'voided')
        AND t.tender_method = 'Cash'`,
    [companyId, shiftId]
  );

  // Cash refunded on voided orders in this shift.
  const refundRes = await tx.query<{ amount: string }>(
    `SELECT COALESCE(SUM(t.amount), 0)::text AS amount
       FROM pos_order_tenders t
       JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
      WHERE t.company_id = $1 AND o.shift_id = $2 AND o.status = 'voided'
        AND t.tender_method = 'Cash'`,
    [companyId, shiftId]
  );

  // Cash-drawer movements recorded against this shift.
  const movementRes = await tx.query<{ movement_type: string; amount: string }>(
    `SELECT movement_type, COALESCE(SUM(amount), 0)::text AS amount
       FROM pos_cash_movements
      WHERE company_id = $1 AND shift_id = $2
      GROUP BY movement_type`,
    [companyId, shiftId]
  );
  const movementMap = sumMovementsByType(movementRes.rows);

  const openingFloat4 = parseDecimal4(shift.opening_float);
  const grossCashSales4 = parseDecimal4(cashGrossRes.rows[0]?.amount ?? '0');
  const cashRefunds4 = parseDecimal4(refundRes.rows[0]?.amount ?? '0');
  const netCashSales4 = grossCashSales4 - cashRefunds4;
  const cashIn4 = (movementMap.get('cash_in') ?? 0n) + (movementMap.get('paid_in') ?? 0n);
  const cashOut4 = (movementMap.get('cash_out') ?? 0n) + (movementMap.get('paid_out') ?? 0n);
  const cashDeposits4 = movementMap.get('deposit') ?? 0n;

  // ExpectedCash = OpeningFloat + CashSales + CashIn - CashRefunds - CashOut - CashDeposits
  // (CashSales here is gross; net cash = gross - refunds.)
  const expectedCash4 =
    openingFloat4 + grossCashSales4 + cashIn4 - cashRefunds4 - cashOut4 - cashDeposits4;
  const variance4 = actualCash4 - expectedCash4;
  const variance = toMoneyNumber(variance4);

  let varianceStatus: 'balanced' | 'over' | 'short' = 'balanced';
  if (variance > 0.01) varianceStatus = 'over';
  else if (variance < -0.01) varianceStatus = 'short';

  // Persist the reconciliation totals for audit.
  await tx.query(
    `UPDATE pos_shifts SET
       closed_at = NOW(),
       closing_float = $2::NUMERIC(12,2),
       cash_in = $3::NUMERIC(12,2),
       cash_out = $4::NUMERIC(12,2),
       cash_refunds = $5::NUMERIC(12,2),
       cash_deposits = $6::NUMERIC(12,2),
       expected_cash = $7::NUMERIC(12,2),
       actual_cash = $8::NUMERIC(12,2),
       variance = $9::NUMERIC(12,2),
       status = 'closed',
       notes = $10,
       updated_at = NOW()
     WHERE company_id = $1 AND id = $11`,
    [
      companyId,
      formatDecimal4(openingFloat4 + netCashSales4 < 0n ? 0n : openingFloat4 + netCashSales4),
      formatDecimal4(cashIn4),
      formatDecimal4(cashOut4),
      formatDecimal4(cashRefunds4),
      formatDecimal4(cashDeposits4),
      formatDecimal4(expectedCash4),
      formatDecimal4(actualCash4),
      formatDecimal4(variance4),
      input.notes || null,
      shiftId,
    ]
  );

  await tx.query(
    `INSERT INTO pos_shift_audit (company_id, shift_id, action, performed_by, details)
     VALUES ($1, $2, 'reconciled', $3, $4)`,
    [
      companyId,
      shiftId,
      actor.userId,
      JSON.stringify({
        actualCash: formatDecimal4(actualCash4),
        expectedCash: formatDecimal4(expectedCash4),
        cashSales: formatDecimal4(grossCashSales4),
        cashIn: formatDecimal4(cashIn4),
        cashRefunds: formatDecimal4(cashRefunds4),
        cashOut: formatDecimal4(cashOut4),
        cashDeposits: formatDecimal4(cashDeposits4),
        variance: formatDecimal4(variance4),
        varianceStatus,
        override: isOverride,
        cashierId: Number(shift.cashier_id),
        notes: input.notes || null,
      }),
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'POS_SHIFT_CLOSED',
    tableName: 'pos_shifts',
    recordId: shiftId,
    newValues: {
      actualCash: formatDecimal4(actualCash4),
      expectedCash: formatDecimal4(expectedCash4),
      cashRefunds: formatDecimal4(cashRefunds4),
      cashDeposits: formatDecimal4(cashDeposits4),
      variance: formatDecimal4(variance4),
      varianceStatus,
      override: isOverride,
      cashierId: Number(shift.cashier_id),
    },
  });

  const shiftSummary = await getPosShiftSummary(tx, companyId, shiftId);
  return { shift: shiftSummary, variance, varianceStatus };
}

function sumTendersByMethod(
  rows: Array<{ tender_method: string; amount: string }>
): Map<string, bigint> {
  const map = new Map<string, bigint>();
  for (const r of rows) {
    const value = parseDecimal4(r.amount);
    map.set(r.tender_method, (map.get(r.tender_method) ?? 0n) + value);
  }
  return map;
}

function sumMovementsByType(
  rows: Array<{ movement_type: string; amount: string }>
): Map<string, bigint> {
  const map = new Map<string, bigint>();
  for (const r of rows) {
    const value = parseDecimal4(r.amount);
    map.set(r.movement_type, (map.get(r.movement_type) ?? 0n) + value);
  }
  return map;
}

/**
 * Get a summary of a POS shift including transaction stats and the cash
 * reconciliation totals. Stats are scoped to the shift, not a time window.
 */
async function getPosShiftSummary(
  tx: Transaction,
  companyId: number,
  shiftId: number
): Promise<PosShiftSummary> {
  const shiftRes = await tx.query<any>(
    `SELECT ps.*, u.username AS cashier_name
       FROM pos_shifts ps
       JOIN users u ON u.id = ps.cashier_id
      WHERE ps.company_id = $1 AND ps.id = $2 LIMIT 1`,
    [companyId, shiftId]
  );
  if (shiftRes.rows.length === 0) {
    throw new AccountingError(404, 'POS shift not found', 'SHIFT_NOT_FOUND');
  }
  const s = shiftRes.rows[0];

  const statsRes = await tx.query<{
    transaction_count: string;
    total_sales: string;
  }>(
    `SELECT
       COUNT(*)::text AS transaction_count,
       COALESCE(SUM(total) FILTER (WHERE status = 'completed'), 0)::text AS total_sales
     FROM pos_orders
     WHERE company_id = $1 AND shift_id = $2`,
    [companyId, shiftId]
  );

  const tenderRes = await tx.query<{ tender_method: string; amount: string }>(
    `SELECT t.tender_method, COALESCE(SUM(t.amount), 0)::text AS amount
       FROM pos_order_tenders t
       JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
      WHERE t.company_id = $1 AND o.shift_id = $2 AND o.status = 'completed'
      GROUP BY t.tender_method`,
    [companyId, shiftId]
  );
  const tenderMap = sumTendersByMethod(tenderRes.rows);

  const refundRes = await tx.query<{ amount: string }>(
    `SELECT COALESCE(SUM(t.amount), 0)::text AS amount
       FROM pos_order_tenders t
       JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
      WHERE t.company_id = $1 AND o.shift_id = $2 AND o.status = 'voided'
        AND t.tender_method = 'Cash'`,
    [companyId, shiftId]
  );

  const cashGrossRes = await tx.query<{ amount: string }>(
    `SELECT COALESCE(SUM(t.amount), 0)::text AS amount
       FROM pos_order_tenders t
       JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
      WHERE t.company_id = $1 AND o.shift_id = $2 AND o.status IN ('completed', 'voided')
        AND t.tender_method = 'Cash'`,
    [companyId, shiftId]
  );

  const movementRes = await tx.query<{ movement_type: string; amount: string }>(
    `SELECT movement_type, COALESCE(SUM(amount), 0)::text AS amount
       FROM pos_cash_movements
      WHERE company_id = $1 AND shift_id = $2
      GROUP BY movement_type`,
    [companyId, shiftId]
  );
  const movementMap = sumMovementsByType(movementRes.rows);

  const stats = statsRes.rows[0];
  const openingFloat4 = parseDecimal4(s.opening_float);
  const totalSales4 = parseDecimal4(stats.total_sales);
  const cashSales4 = tenderMap.get('Cash') ?? 0n;
  const cardSales4 = (tenderMap.get('Card') ?? 0n) + (tenderMap.get('Credit Card') ?? 0n);
  const mobileMoneySales4 = tenderMap.get('Mobile Money') ?? 0n;
  const otherSales4 = totalSales4 - cashSales4 - cardSales4 - mobileMoneySales4;
  const cashRefunds4 = parseDecimal4(refundRes.rows[0]?.amount ?? '0');
  const grossCashSales4 = parseDecimal4(cashGrossRes.rows[0]?.amount ?? '0');
  const netCashSales4 = grossCashSales4 - cashRefunds4;
  const cashIn4 = (movementMap.get('cash_in') ?? 0n) + (movementMap.get('paid_in') ?? 0n);
  const cashOut4 = (movementMap.get('cash_out') ?? 0n) + (movementMap.get('paid_out') ?? 0n);
  const cashDeposits4 = movementMap.get('deposit') ?? 0n;
  const expectedCash4 =
    openingFloat4 + netCashSales4 + cashIn4 - cashOut4 - cashDeposits4;

  return {
    id: Number(s.id),
    cashierId: Number(s.cashier_id),
    cashierName: s.cashier_name,
    openedAt: s.opened_at,
    closedAt: s.closed_at,
    openingFloat: toMoneyNumber(openingFloat4),
    closingFloat: s.closing_float != null ? toMoneyNumber(parseDecimal4(s.closing_float)) : null,
    cashIn: toMoneyNumber(cashIn4),
    cashOut: toMoneyNumber(cashOut4),
    cashRefunds: toMoneyNumber(cashRefunds4),
    cashDeposits: toMoneyNumber(cashDeposits4),
    expectedCash: toMoneyNumber(expectedCash4),
    actualCash: s.actual_cash != null ? toMoneyNumber(parseDecimal4(s.actual_cash)) : null,
    variance: s.variance != null ? toMoneyNumber(parseDecimal4(s.variance)) : null,
    status: s.status,
    notes: s.notes,
    transactionCount: Number(stats.transaction_count),
    totalSales: toMoneyNumber(totalSales4),
    cashSales: toMoneyNumber(cashSales4),
    cardSales: toMoneyNumber(cardSales4),
    mobileMoneySales: toMoneyNumber(mobileMoneySales4),
    otherSales: toMoneyNumber(otherSales4 < 0n ? 0n : otherSales4),
  };
}

/**
 * List all POS shifts for a company, optionally filtered by status.
 */
export async function listPosShifts(
  tx: Transaction,
  companyId: number,
  filters?: { status?: 'open' | 'closed'; cashierId?: number; limit?: number }
): Promise<{ shifts: PosShiftSummary[] }> {
  const conditions: string[] = ['ps.company_id = $1'];
  const params: any[] = [companyId];
  let paramIdx = 2;

  if (filters?.status) {
    conditions.push(`ps.status = $${paramIdx++}`);
    params.push(filters.status);
  }
  if (filters?.cashierId) {
    conditions.push(`ps.cashier_id = $${paramIdx++}`);
    params.push(filters.cashierId);
  }

  const limit = Math.min(filters?.limit || 50, 200);
  const query = `
    SELECT ps.id
      FROM pos_shifts ps
     WHERE ${conditions.join(' AND ')}
     ORDER BY ps.opened_at DESC
     LIMIT ${limit}
  `;

  const shiftsRes = await tx.query<{ id: number }>(query, params);
  const shifts: PosShiftSummary[] = [];
  for (const row of shiftsRes.rows) {
    shifts.push(await getPosShiftSummary(tx, companyId, Number(row.id)));
  }
  return { shifts };
}

/**
 * Get transactions for a specific shift.
 */
export async function getPosShiftTransactions(
  tx: Transaction,
  companyId: number,
  shiftId: number
): Promise<{
  transactions: Array<{
    id: number;
    receiptNumber: string;
    amount: number;
    cashAmount: number;
    tenderMode: string;
    status: string;
    createdAt: string;
  }>;
}> {
  const shiftRes = await tx.query<{ id: number }>(
    `SELECT id FROM pos_shifts WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, shiftId]
  );
  if (shiftRes.rows.length === 0) {
    throw new AccountingError(404, 'POS shift not found', 'SHIFT_NOT_FOUND');
  }

  const txRes = await tx.query<any>(
    `SELECT o.id, o.receipt_number, o.total::text, o.tender_mode, o.status, o.created_at,
            COALESCE(SUM(CASE WHEN t.tender_method = 'Cash' THEN t.amount ELSE 0 END), 0)::text AS cash_amount
       FROM pos_orders o
       LEFT JOIN pos_order_tenders t
         ON t.company_id = o.company_id AND t.pos_order_id = o.id
      WHERE o.company_id = $1 AND o.shift_id = $2
      GROUP BY o.id
      ORDER BY o.created_at DESC`,
    [companyId, shiftId]
  );

  return {
    transactions: txRes.rows.map(r => ({
      id: Number(r.id),
      receiptNumber: r.receipt_number,
      amount: toMoneyNumber(parseDecimal4(r.total)),
      cashAmount: toMoneyNumber(parseDecimal4(r.cash_amount)),
      tenderMode: r.tender_mode,
      status: r.status,
      createdAt: r.created_at,
    })),
  };
}

/**
 * Suspend a POS order (park it for later).
 */
export async function suspendPosOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: PosSuspendInput
): Promise<{ suspendedSale: { id: number; posOrderId: number; suspendedAt: string; status: string } }> {
  const { posOrderId } = input;

  // Verify order exists and belongs to this cashier's open shift
  const orderRes = await tx.query<any>(
    `SELECT po.id, po.status, po.created_by,
            (SELECT ps.id FROM pos_shifts ps
              WHERE ps.company_id = po.company_id
                AND ps.cashier_id = po.created_by
                AND ps.status = 'open'
              LIMIT 1) AS shift_id,
            (SELECT ps.status FROM pos_shifts ps
              WHERE ps.company_id = po.company_id
                AND ps.cashier_id = po.created_by
                AND ps.status = 'open'
              LIMIT 1) AS shift_status
       FROM pos_orders po
      WHERE po.company_id = $1 AND po.id = $2 FOR UPDATE OF po`,
    [companyId, posOrderId]
  );
  if (orderRes.rows.length === 0) {
    throw new AccountingError(404, 'POS order not found', 'POS_ORDER_NOT_FOUND');
  }
  const order = orderRes.rows[0];
  if (order.status !== 'completed') {
    throw new AccountingError(409, 'Only completed orders can be suspended', 'INVALID_ORDER_STATUS');
  }
  if (!order.shift_id) {
    throw new AccountingError(409, 'No open shift found for cashier', 'NO_OPEN_SHIFT');
  }

  const suspendIns = await tx.query<{ id: number }>(
    `INSERT INTO pos_suspended_sales (company_id, shift_id, pos_order_id, status, client_token)
     VALUES ($1, $2, $3, 'suspended', $4)
     ON CONFLICT (company_id, client_token) WHERE client_token IS NOT NULL
     DO UPDATE SET client_token = EXCLUDED.client_token
     RETURNING id`,
    [companyId, order.shift_id, posOrderId, input.suspendId?.trim() || null]
  );

  // Log audit
  await tx.query(
    `INSERT INTO pos_shift_audit (company_id, shift_id, action, performed_by, details)
     VALUES ($1, $2, 'suspended', $3, $4)`,
    [companyId, order.shift_id, actor.userId, JSON.stringify({ posOrderId, notes: input.notes || null })]
  );

  return {
    suspendedSale: {
      id: Number(suspendIns.rows[0].id),
      posOrderId,
      suspendedAt: new Date().toISOString(),
      status: 'suspended',
    },
  };
}

/**
 * Resume a suspended POS order.
 */
export async function resumePosOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: PosResumeInput
): Promise<{ suspendedSale: { id: number; posOrderId: number; resumedAt: string; status: string } }> {
  const { suspendedSaleId } = input;

  const suspendRes = await tx.query<any>(
    `SELECT ps.id, ps.shift_id, ps.pos_order_id, ps.status, ps.shift_id, pshift.cashier_id
       FROM pos_suspended_sales ps
       JOIN pos_shifts pshift ON pshift.company_id = ps.company_id AND pshift.id = ps.shift_id
      WHERE ps.company_id = $1 AND ps.id = $2 FOR UPDATE`,
    [companyId, suspendedSaleId]
  );
  if (suspendRes.rows.length === 0) {
    throw new AccountingError(404, 'Suspended sale not found', 'SUSPENDED_SALE_NOT_FOUND');
  }
  const suspended = suspendRes.rows[0];
  if (suspended.status !== 'suspended') {
    throw new AccountingError(409, 'Suspended sale is not in suspended status', 'INVALID_STATUS');
  }

  await tx.query(
    `UPDATE pos_suspended_sales SET status = 'resumed', resumed_at = NOW()
       WHERE company_id = $1 AND id = $2`,
    [companyId, suspendedSaleId]
  );

  // Log audit
  await tx.query(
    `INSERT INTO pos_shift_audit (company_id, shift_id, action, performed_by, details)
     VALUES ($1, $2, 'resumed', $3, $4)`,
    [companyId, suspended.shift_id, actor.userId, JSON.stringify({ suspendedSaleId, posOrderId: suspended.pos_order_id })]
  );

  return {
    suspendedSale: {
      id: suspendedSaleId,
      posOrderId: Number(suspended.pos_order_id),
      resumedAt: new Date().toISOString(),
      status: 'resumed',
    },
  };
}

/**
 * List suspended sales for a company.
 */
export async function listSuspendedSales(
  tx: Transaction,
  companyId: number,
  filters?: { status?: 'suspended' | 'resumed'; shiftId?: number }
): Promise<{ suspendedSales: Array<{ id: number; shiftId: number; posOrderId: number; suspendedAt: string; resumedAt: string | null; status: string; clientToken: string | null }> }> {
  const conditions: string[] = ['company_id = $1'];
  const params: any[] = [companyId];
  let paramIdx = 2;

  if (filters?.status) {
    conditions.push(`status = $${paramIdx++}`);
    params.push(filters.status);
  }
  if (filters?.shiftId) {
    conditions.push(`shift_id = $${paramIdx++}`);
    params.push(filters.shiftId);
  }

  const res = await tx.query<any>(
    `SELECT id, shift_id, pos_order_id, suspended_at, resumed_at, status, client_token
       FROM pos_suspended_sales
      WHERE ${conditions.join(' AND ')}
      ORDER BY suspended_at DESC
      LIMIT 100`,
    params
  );

  return {
    suspendedSales: res.rows.map(r => ({
      id: Number(r.id),
      shiftId: Number(r.shift_id),
      posOrderId: Number(r.pos_order_id),
      suspendedAt: r.suspended_at,
      resumedAt: r.resumed_at,
      status: r.status,
      clientToken: r.client_token ?? null,
    })),
  };
}

/**
 * Lookup an item by barcode.
 */
export async function lookupBarcode(
  tx: Transaction,
  companyId: number,
  barcode: string
): Promise<PosBarcodeLookupResult> {
  if (!barcode || barcode.trim().length === 0) {
    return { found: false, error: 'Barcode is required' };
  }

  const res = await tx.query<any>(
    `SELECT id, sku, name, item_type, description, unit_cost::text, sales_price::text,
            on_hand::text, COALESCE(reserved_qty, 0)::text AS reserved_qty,
            usage_unit, is_taxable, income_account_id, barcode
       FROM inventory_items
      WHERE company_id = $1 AND barcode = $2 AND is_active = TRUE
      LIMIT 1`,
    [companyId, barcode.trim()]
  );

  if (res.rows.length === 0) {
    return { found: false, error: 'No item found with this barcode' };
  }

  const item = res.rows[0];
  return {
    found: true,
    item: {
      id: Number(item.id),
      sku: item.sku,
      name: item.name,
      itemType: item.item_type,
      description: item.description,
      unitCost: Number(item.unit_cost),
      salesPrice: toMoneyNumber(parseDecimal4(item.sales_price)),
      onHand: Number(item.on_hand) - Number(item.reserved_qty),
      reservedQty: Number(item.reserved_qty),
      usageUnit: item.usage_unit,
      isTaxable: Boolean(item.is_taxable),
      incomeAccountId: Number(item.income_account_id),
      barcode: item.barcode,
    },
  };
}

/**
 * Get or create the current user's open shift.
 * If no shift is open, this returns null.
 */
export async function getCurrentUserShift(
  tx: Transaction,
  companyId: number,
  userId: number
): Promise<PosShiftSummary | null> {
  const res = await tx.query<{ id: number }>(
    `SELECT id FROM pos_shifts WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' LIMIT 1`,
    [companyId, userId]
  );
  if (res.rows.length === 0) {
    return null;
  }
  return getPosShiftSummary(tx, companyId, Number(res.rows[0].id));
}

// ─── Refunds ───────────────────────────────────────────────────────────

export interface PosRefundInput {
  posOrderId: number;
  amount: number | string;
  reason?: string | null;
  shiftId?: number | null;
  refundAccountId?: number | null;
  /** Return refunded stock to inventory (restores FIFO cost to the original lots). */
  restock?: boolean;
  /**
   * Explicit quantities to restock for a partial refund. Quantities are in the
   * item's base inventory unit and may not exceed the net quantity sold on the
   * original POS invoice (minus anything already returned).
   */
  restockLines?: Array<{
    itemId: number;
    quantity: string | number;
    variantId?: number | null;
    disposition?: 'restock' | 'scrap' | 'quarantine' | 'return_to_supplier';
    conditionNotes?: string | null;
  }>;
  returnLines?: Array<{
    itemId: number;
    quantity: string | number;
    variantId?: number | null;
    disposition?: 'restock' | 'scrap' | 'quarantine' | 'return_to_supplier';
    conditionNotes?: string | null;
  }>;
}

export interface PosRefundResult {
  id: number;
  companyId: number;
  posOrderId: number;
  shiftId: number | null;
  refundedBy: number;
  amount: string;
  reason: string | null;
  status: string;
  createdAt: string;
  restocked?: boolean;
  restockedCost?: string;
  journalTxnId?: number | null;
  refundAccountId?: number | null;
}

/**
 * Record a refund linked to an original completed POS order.
 *
 * Rejects:
 *  - non-existent orders
 *  - orders not in `completed` status
 *  - cumulative refunds that exceed the order total (order row is locked)
 *  - returning/restocking more than the net sold quantity, or the same unit twice
 *
 * Posts a balanced refund journal entry for every partial or full refund, and
 * credits Inventory/COGS only for quantities inspected with `restock`
 * disposition (never for scrap/quarantine or non-restock refunds).
 */
export async function createPosRefund(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: PosRefundInput
): Promise<PosRefundResult> {
  const amount4 = parseDecimal4(input.amount);
  if (amount4 <= 0n) {
    throw new AccountingError(400, 'Refund amount must be greater than zero', 'REFUND_INVALID_AMOUNT');
  }

  const poRes = await tx.query<any>(
    `SELECT id, receipt_number, customer_id, order_date::text AS order_date,
            net_subtotal::text AS net_subtotal,
            total::text AS total, tax_amount::text AS tax_amount,
            status, refunded_amount::text AS refunded_amount,
            deposit_to_account_id, journal_txn_id, invoice_id
       FROM pos_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, input.posOrderId]
  );
  if (poRes.rows.length === 0) {
    throw new AccountingError(404, 'POS order not found', 'POS_ORDER_NOT_FOUND');
  }
  const po = poRes.rows[0];
  if (po.status !== 'completed') {
    throw new AccountingError(
      409,
      `Refund only allowed for completed orders (current status: ${po.status})`,
      'POS_ORDER_NOT_REFUNDABLE'
    );
  }
  const total4 = parseDecimal4(po.total);
  const alreadyRefunded4 = parseDecimal4(po.refunded_amount ?? 0);
  const nextRefunded4 = alreadyRefunded4 + amount4;
  if (nextRefunded4 > total4) {
    throw new AccountingError(
      400,
      `Refund amount (${formatDecimal4(amount4)}) exceeds remaining refundable amount (${formatDecimal4(total4 - alreadyRefunded4)})`,
      'REFUND_EXCEEDS_TOTAL'
    );
  }

  let shiftId: number | null = input.shiftId ?? null;
  if (shiftId == null) {
    const openShift = await tx.query<{ id: number }>(
      `SELECT id FROM pos_shifts WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' ORDER BY opened_at DESC LIMIT 1`,
      [companyId, actor.userId]
    );
    shiftId = openShift.rows[0]?.id ?? null;
  }

  const ins = await tx.query<any>(
    `INSERT INTO pos_refunds (company_id, pos_order_id, shift_id, refunded_by, amount, reason)
     VALUES ($1, $2, $3, $4, $5::NUMERIC(19,4), $6)
     RETURNING id, company_id, pos_order_id, shift_id, refunded_by, amount::text AS amount, reason, status, created_at`,
    [companyId, input.posOrderId, shiftId, actor.userId, formatDecimal4(amount4), input.reason?.trim() || null]
  );
  const row = ins.rows[0];
  const refundId = Number(row.id);

  await tx.query(
    `UPDATE pos_orders SET refunded_amount = refunded_amount + $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
    [companyId, input.posOrderId, formatDecimal4(amount4)]
  );

  const orderTotal4 = parseDecimal4(po.total ?? 0);
  const orderTax4 = parseDecimal4(po.tax_amount ?? 0);
  const fullyRefunded = orderTotal4 > 0n && alreadyRefunded4 + amount4 >= orderTotal4;

  // Optional return inspection & restock: restore restocked quantities to their
  // original FIFO lots at original issue cost; record non-restockable items
  // (scrap / quarantine / return_to_supplier) without touching stock.
  let restocked = false;
  let totalRestockedCost4 = 0n;
  const restockByAsset = new Map<number, bigint>();
  const restockByCogs = new Map<number, bigint>();
  const rawLines =
    input.restockLines && input.restockLines.length > 0
      ? input.restockLines
      : input.returnLines && input.returnLines.length > 0
        ? input.returnLines
        : null;

  if (input.restock || (rawLines && rawLines.length > 0)) {
    if (!po.invoice_id) {
      throw new AccountingError(
        409,
        'This POS order has no linked sale invoice, so its FIFO cost cannot be traced for restocking.',
        'RESTOCK_REQUIRES_INVOICE'
      );
    }
    const invoiceId = Number(po.invoice_id);
    const allocSrc = await tx.query<{ source_type: string }>(
      `SELECT source_type
         FROM inventory_lot_allocations
        WHERE company_id = $1 AND source_id = $2 AND source_type IN ('invoice','sales_receipt')
        ORDER BY CASE source_type WHEN 'sales_receipt' THEN 0 ELSE 1 END
        LIMIT 1`,
      [companyId, invoiceId]
    );
    const originalSourceType = allocSrc.rows[0]?.source_type || 'invoice';
    const soldRes = await tx.query<any>(
      `SELECT im.item_id, im.variant_id, SUM(-im.quantity_delta)::text AS qty,
              MAX(im.unit_cost)::text AS unit_cost,
              ii.asset_account_id, ii.cogs_account_id
         FROM inventory_movements im
         JOIN inventory_items ii ON ii.company_id = im.company_id AND ii.id = im.item_id
        WHERE im.company_id = $1
          AND im.source_type IN ('invoice','sales_receipt','pos_sale')
          AND im.source_id = $2
          AND im.quantity_delta < 0
          AND im.movement_type = 'sale'
          AND im.reverses_movement_id IS NULL
        GROUP BY im.item_id, im.variant_id, ii.asset_account_id, ii.cogs_account_id`,
      [companyId, invoiceId]
    );
    if (soldRes.rows.length === 0) {
      throw new AccountingError(409, 'No sold inventory lines were found for this POS order', 'RESTOCK_NO_SOLD_LINES');
    }
    const priorRes = await tx.query<any>(
      `SELECT item_id, COALESCE(SUM(quantity), 0)::text AS qty
         FROM customer_return_dispositions
        WHERE company_id = $1
          AND original_source_type IN ('invoice','sales_receipt','pos_sale')
          AND original_source_id = $2
        GROUP BY item_id`,
      [companyId, invoiceId]
    );
    const priorReturned = new Map<number, bigint>();
    for (const p of priorRes.rows) priorReturned.set(Number(p.item_id), parseDecimal6(p.qty));

    const availableByItem = new Map<
      number,
      { qty6: bigint; variantId: number | null; unitCost: string; assetAccountId: number; cogsAccountId: number }
    >();
    for (const s of soldRes.rows) {
      const itemId = Number(s.item_id);
      const sold6 = parseDecimal6(s.qty);
      const already6 = priorReturned.get(itemId) ?? 0n;
      const net6 = sold6 - already6;
      const prev = availableByItem.get(itemId);
      availableByItem.set(itemId, {
        qty6: (prev?.qty6 ?? 0n) + (net6 > 0n ? net6 : 0n),
        variantId: prev?.variantId ?? (s.variant_id ? Number(s.variant_id) : null),
        unitCost: prev?.unitCost ?? String(s.unit_cost ?? '0'),
        assetAccountId: Number(s.asset_account_id),
        cogsAccountId: Number(s.cogs_account_id),
      });
    }

    type RequestedDisposition = {
      itemId: number;
      qty6: bigint;
      variantId: number | null;
      disposition: 'restock' | 'scrap' | 'quarantine' | 'return_to_supplier';
      conditionNotes: string | null;
    };
    let requested: RequestedDisposition[];
    if (rawLines && rawLines.length > 0) {
      requested = rawLines.map(l => ({
        itemId: Number(l.itemId),
        qty6: parseDecimal6(l.quantity),
        variantId: l.variantId == null ? null : Number(l.variantId),
        disposition: l.disposition || 'restock',
        conditionNotes: l.conditionNotes ?? null,
      }));
    } else {
      if (!fullyRefunded) {
        throw new AccountingError(
          400,
          'Restocking a partial refund requires explicit restockLines with the returned quantities.',
          'RESTOCK_REQUIRES_LINES_FOR_PARTIAL_REFUND'
        );
      }
      requested = Array.from(availableByItem.entries()).map(([itemId, v]) => ({
        itemId,
        qty6: v.qty6,
        variantId: v.variantId,
        disposition: 'restock' as const,
        conditionNotes: null,
      }));
    }

    const totalByItem = new Map<number, bigint>();
    for (const r of requested) {
      if (r.qty6 <= 0n) continue;
      totalByItem.set(r.itemId, (totalByItem.get(r.itemId) ?? 0n) + r.qty6);
    }
    for (const [itemId, totalQty6] of totalByItem.entries()) {
      const available = availableByItem.get(itemId);
      if (!available) throw new AccountingError(400, `Item ${itemId} was not sold on this POS order`, 'RESTOCK_ITEM_NOT_SOLD');
      if (totalQty6 > available.qty6) {
        throw new AccountingError(
          409,
          `Cannot return more than the net sold quantity (remaining: ${formatDecimal6(available.qty6)})`,
          'RESTOCK_EXCEEDS_SOLD_QTY'
        );
      }
    }

    for (const r of requested) {
      if (r.qty6 <= 0n) continue;
      const available = availableByItem.get(r.itemId)!;
      if (r.disposition === 'restock') {
        const res = await restockReturnedGoods(tx, companyId, actor, {
          itemId: r.itemId,
          quantityBase: formatDecimal6(r.qty6),
          variantId: r.variantId ?? available.variantId,
          sourceType: 'pos_refund_restock',
          sourceId: refundId,
          originalSourceType,
          originalSourceId: invoiceId,
          fallbackUnitCostBase: available.unitCost,
          conditionNotes: r.conditionNotes,
          journalTxnId: null,
        });
        const cost4 = parseDecimal4(res.totalCost);
        totalRestockedCost4 += cost4;
        if (cost4 > 0n) {
          restockByAsset.set(available.assetAccountId, (restockByAsset.get(available.assetAccountId) ?? 0n) + cost4);
          restockByCogs.set(available.cogsAccountId, (restockByCogs.get(available.cogsAccountId) ?? 0n) + cost4);
        }
        restocked = true;
      } else {
        await recordReturnDisposition(tx, companyId, actor, {
          itemId: r.itemId,
          variantId: r.variantId ?? available.variantId,
          quantityBase: formatDecimal6(r.qty6),
          disposition: r.disposition,
          sourceType: 'pos_refund_restock',
          sourceId: refundId,
          originalSourceType,
          originalSourceId: invoiceId,
          conditionNotes: r.conditionNotes,
          unitCostBase: available.unitCost,
          journalTxnId: null,
        });
      }
    }
  }

  // Post a balanced refund journal for every partial or full refund so GL
  // revenue/tax/cash and inventory/COGS stay synchronized at every step.
  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const wfAccts = await resolveWorkflowAccounts(tx, companyId, actor);
  const smartAccts = await resolveSmartOpsAccounts(tx, companyId, actor);

  let depositAccountId = po.deposit_to_account_id ? Number(po.deposit_to_account_id) : wfAccts.undeposited1050;
  if (input.refundAccountId !== undefined && input.refundAccountId !== null) {
    const resolvedRefundAcct = await resolveEligibleFinancialAccount(tx, companyId, input.refundAccountId, {
      allowUndeposited: true,
      allowCreditCard: true,
      fieldLabel: 'POS refund account',
      errorCode: 'INVALID_REFUND_ACCOUNT',
    });
    depositAccountId = resolvedRefundAcct.id;
  }

  let taxRefund4 = 0n;
  if (orderTotal4 > 0n && orderTax4 > 0n) {
    taxRefund4 = divRoundBigInt(amount4 * orderTax4, orderTotal4, ctx.roundingMode);
    if (taxRefund4 > amount4) taxRefund4 = amount4;
  }
  const revRefund4 = amount4 - taxRefund4;

  const refundJeLines: JournalLineInput[] = [];
  if (revRefund4 > 0n) {
    refundJeLines.push({
      accountId: smartAccts.revenue4000,
      debit: formatDecimal4(revRefund4),
      credit: '0.0000',
      description: `POS Refund Revenue Reversal — ${po.receipt_number || `#${po.id}`}`,
      partyType: 'customer',
      partyId: po.customer_id ? Number(po.customer_id) : undefined,
    });
  }
  if (taxRefund4 > 0n) {
    refundJeLines.push({
      accountId: ctx.salesTax2200,
      debit: formatDecimal4(taxRefund4),
      credit: '0.0000',
      description: `POS Refund Tax Reversal — ${po.receipt_number || `#${po.id}`}`,
    });
  }
  refundJeLines.push({
    accountId: depositAccountId,
    debit: '0.0000',
    credit: formatDecimal4(amount4),
    description: `POS Refund Tender Out — ${po.receipt_number || `#${po.id}`}`,
    partyType: 'customer',
    partyId: po.customer_id ? Number(po.customer_id) : undefined,
  });
  for (const [assetId, cost4] of restockByAsset.entries()) {
    if (cost4 > 0n) {
      refundJeLines.push({
        accountId: assetId,
        debit: formatDecimal4(cost4),
        credit: '0.0000',
        description: `POS Return Restocked to Inventory — ${po.receipt_number || `#${po.id}`}`,
      });
    }
  }
  for (const [cogsId, cost4] of restockByCogs.entries()) {
    if (cost4 > 0n) {
      refundJeLines.push({
        accountId: cogsId,
        debit: '0.0000',
        credit: formatDecimal4(cost4),
        description: `POS Return Original FIFO COGS Reversal — ${po.receipt_number || `#${po.id}`}`,
      });
    }
  }

  const refundDate = todayIsoDate();
  const postedRefundJe = await postJournalEntry(tx, companyId, actor, {
    txnDate: refundDate,
    description: `POS Refund #${refundId} (${po.receipt_number || `Order #${po.id}`})`,
    reference: po.receipt_number || `POS-REF-${refundId}`,
    sourceType: 'pos_refund',
    sourceId: refundId,
    idempotencyKey: `pos-refund-je-${companyId}-${refundId}`,
    lines: refundJeLines,
  });
  const refundJournalTxnId = postedRefundJe.transaction.id;

  const refundAcctMeta = await tx.query<{ account_type: string }>(
    `SELECT account_type FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, depositAccountId]
  );
  const refundAcctType = refundAcctMeta.rows[0]?.account_type;
  if (refundAcctType === 'Bank' || refundAcctType === 'CreditCard') {
    const baRes = await tx.query<{ id: number }>(
      `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
      [companyId, depositAccountId]
    );
    let customerName = 'Walk-in Customer';
    if (po.customer_id) {
      const custRes = await tx.query<{ company_name: string | null; name: string | null }>(
        `SELECT company_name, name FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, Number(po.customer_id)]
      );
      customerName = custRes.rows[0]?.company_name || custRes.rows[0]?.name || customerName;
    }
    await tx.query(
      `INSERT INTO bank_transactions (
         company_id, account_id, bank_account_id, txn_date, payee, txn_type,
         ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, customer_id, category
       ) VALUES (
         $1, $2, $3, $4::DATE, $5, $6,
         $7, $8, $9::NUMERIC(19,4), FALSE, 'posted', $10, $11, $12, 'POS Refund'
       )`,
      [
        companyId,
        depositAccountId,
        baRes.rows[0] ? Number(baRes.rows[0].id) : null,
        refundDate,
        customerName,
        refundAcctType === 'CreditCard' ? 'Credit Card Refund' : 'Debit',
        po.receipt_number || `POS-REF-${refundId}`,
        input.reason?.trim() || `POS Refund #${refundId}`,
        formatDecimal4(-amount4),
        smartAccts.revenue4000,
        refundJournalTxnId,
        po.customer_id ? Number(po.customer_id) : null,
      ]
    );
  }

  await tx.query(
    `UPDATE pos_refunds SET journal_txn_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, refundId, refundJournalTxnId]
  );
  await tx.query(
    `UPDATE customer_return_dispositions
        SET journal_txn_id = $3
      WHERE company_id = $1 AND source_type = 'pos_refund_restock' AND source_id = $2`,
    [companyId, refundId, refundJournalTxnId]
  );

  if (po.invoice_id) {
    const orderSubtotal4 = parseDecimal4(po.net_subtotal ?? 0);
    await reverseContributionForPosRefund(tx, companyId, actor, {
      invoiceId: Number(po.invoice_id),
      receiptNumber: po.receipt_number || `POS-${po.id}`,
      refundId,
      orderSubtotal4: orderSubtotal4 > 0n ? orderSubtotal4 : revRefund4,
      orderTotal4,
      refundAmount4: amount4,
      isFullyRefunded: fullyRefunded,
      refundDate,
      reason: input.reason,
    });
  }

  return {
    id: refundId,
    companyId: Number(row.company_id),
    posOrderId: Number(row.pos_order_id),
    shiftId: row.shift_id == null ? null : Number(row.shift_id),
    refundedBy: Number(row.refunded_by),
    amount: row.amount,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
    restocked,
    restockedCost: formatDecimal4(totalRestockedCost4),
    journalTxnId: refundJournalTxnId,
    refundAccountId: depositAccountId,
  };
}

export async function listPosRefunds(
  tx: Transaction,
  companyId: number,
  opts: { posOrderId?: number; shiftId?: number } = {}
): Promise<PosRefundResult[]> {
  const params: any[] = [companyId];
  let where = 'WHERE company_id = $1';
  if (opts.posOrderId) {
    params.push(opts.posOrderId);
    where += ` AND pos_order_id = $${params.length}`;
  }
  if (opts.shiftId) {
    params.push(opts.shiftId);
    where += ` AND shift_id = $${params.length}`;
  }
  const res = await tx.query<any>(
    `SELECT id, company_id, pos_order_id, shift_id, refunded_by, amount::text AS amount, reason, status, created_at
       FROM pos_refunds ${where} ORDER BY created_at DESC`,
    params
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    posOrderId: Number(r.pos_order_id),
    shiftId: r.shift_id == null ? null : Number(r.shift_id),
    refundedBy: Number(r.refunded_by),
    amount: r.amount,
    reason: r.reason,
    status: r.status,
    createdAt: r.created_at,
  }));
}
