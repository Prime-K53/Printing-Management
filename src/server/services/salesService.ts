import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { queueMessage } from './communicationsService.ts';
import { extractBranchNameFromNotes, resolveCustomerBranchId } from './customerService.ts';
import { recordLocationAudit, validateSchoolLocation } from './schoolLocationService.ts';
import { reverseAdvanceAllocationsForInvoiceVoid } from './customerAdvanceService.ts';
import {
  AccountingError,
  ActorContext,
  getCompanyAccountingPrefs,
  JournalLineInput,
  postJournalEntry,
  reverseJournalEntry,
} from './accountingEngine.ts';
import {
  addDaysToIso,
  advanceRecurringDate,
  assertIsoDate,
  buildPaginationMeta,
  checkRouteIdempotency,
  computeTax4,
  convertForeign4ToBase4,
  divRoundBigInt,
  formatDecimal6,
  generateNextDocNumber,
  getCustomerCreditExposure,
  multiplyQty6ByRate4,
  type PaginationMeta,
  type PaginationParams,
  parseDecimal6,
  recalculateCustomerBalance,
  resolveCommercialContext,
  resolveExchangeRate6,
  saveRouteIdempotency,
  todayIsoDate,
} from './commercialHelpers.ts';
import { hasPermission } from '../permissions.ts';
import { deriveLegacyPaymentMethodLabel, resolveEligibleFinancialAccount } from './bankingService.ts';
import {
  absBigInt,
  formatDecimal2,
  formatDecimal4,
  parseDecimal4,
  toMoneyNumber,
} from '../lib/decimal.ts';
import { resolveTaxRatePct } from './taxService.ts';
import { getConfiguredPaymentTermsDays, readMasterSettingsBundle } from './settingsService.ts';
import {
  resolveCustomerSegmentAndPriceList,
  computeProfitMetrics4,
  enforceDocumentPricingPolicy,
  resolveItemPrice,
} from './pricingEngineService.ts';
import { stripTransportReserveFields } from '../../shared/transportReserveSanitizer.ts';
import {
  resolveAuthoritativeItemCost,
  resolveEffectiveBom,
  selectEffectiveBomRows,
} from './costingService.ts';
import {
  allocateFifoForIssue,
  isStockManagedCategory,
  recordReturnDisposition,
  restockReturnedGoods,
  returnQtyToOriginatingLots,
  reverseLotAllocationsForSource,
  reverseReceiptLotsForSource,
} from './fifoLotService.ts';
import { resolveRawMaterialUsageUnitCost6 } from '../../shared/costingMath.ts';
import { computeDocumentDiscountsAndTotals } from './discountMath.ts';
import {
  applyReferralTrackingOnInvoice,
  getCustomerReferralEligibility,
  recordCustomerReferrerOnCreate,
  tryQualifyAndAwardInvoiceReferral,
  voidPendingInvoiceReferral,
} from './invoiceReferralService.ts';
import { resolveSmartOpsAccounts } from './smartOpsService.ts';
import {
  recordSalesInvoiceContribution,
  reverseContributionForCreditApplication,
  reverseSalesInvoiceContribution,
} from './transportReserveService.ts';
import { checkCustomerContractCompliance } from './customerAgreementService.ts';

// ============================================================================
// CUSTOMERS & RESELLER PERMITS & PAYMENT TERMS
// ============================================================================

export async function listPaymentTerms(tx: Transaction, companyId: number) {
  const res = await tx.query<{
    id: number;
    name: string;
    kind: string;
    net_days: number;
    discount_percent: string;
    discount_days: number;
  }>(
    `SELECT id, name, kind, net_days, discount_percent::text, discount_days
       FROM payment_terms
      WHERE company_id = $1 AND is_active = TRUE
      ORDER BY net_days ASC, id ASC`,
    [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    name: r.name,
    kind: r.kind,
    netDays: Number(r.net_days),
    discountPercent: Number(r.discount_percent),
    discountDays: Number(r.discount_days),
  }));
}

function mapCustomerRow(r: any) {
  return {
    id: Number(r.id),
    parentCustomerId: r.parent_customer_id !== null ? Number(r.parent_customer_id) : null,
    schoolParentCustomerId: r.school_parent_customer_id !== null ? Number(r.school_parent_customer_id) : null,
    accountRole: r.account_role || 'standalone',
    departmentCode: r.department_code || null,
    parentSchoolName: r.parent_school_name || null,
    parentBillingAddress: r.parent_billing_address || null,
    parentPhone: r.parent_phone || null,
    customerType: r.customer_type,
    districtId: r.district_id !== null && r.district_id !== undefined ? Number(r.district_id) : null,
    districtName: r.district_name || null,
    zoneId: r.zone_id !== null && r.zone_id !== undefined ? Number(r.zone_id) : null,
    zoneName: r.zone_name || null,
    locationVerifiedAt: r.location_verified_at ? new Date(r.location_verified_at).toISOString() : null,
    customerSegmentId: r.customer_segment_id !== null && r.customer_segment_id !== undefined ? Number(r.customer_segment_id) : null,
    customerSegmentCode: r.segment_code || r.customer_type || null,
    customerSegmentName: r.segment_name || null,
    priceListId: r.price_list_id !== null && r.price_list_id !== undefined ? Number(r.price_list_id) : null,
    priceListName: r.price_list_name || null,
    name: r.name,
    companyName: r.company_name,
    email: r.email || '',
    phone: r.phone || '',
    billingAddress: r.billing_address || '',
    shippingAddress: r.shipping_address || '',
    paymentTermId: r.payment_term_id !== null ? Number(r.payment_term_id) : null,
    terms: r.terms_label,
    creditLimit: r.credit_limit !== null ? Number(r.credit_limit) : null,
    balance: toMoneyNumber(parseDecimal4(r.balance)),
    balanceExact: r.balance,
    isTaxExempt: Boolean(r.is_tax_exempt),
    taxExemptionValid: Boolean(r.tax_exemption_valid),
    taxExemptionExpiry: r.tax_exemption_expiry,
    notes: r.notes || '',
    isActive: Boolean(r.is_active),
    customerCode: r.customer_code ?? '',
    customerStatus: r.customer_status,
    currencyCode: r.currency_code || 'MWK',
    openingBalanceInvoiceId:
      r.opening_balance_invoice_id !== null ? Number(r.opening_balance_invoice_id) : null,
    dateJoined: r.date_joined || null,
    referredByCustomerId: r.referred_by_customer_id !== null ? Number(r.referred_by_customer_id) : null,
    referredByName: r.referred_by_name || null,
  };
}

const CUSTOMER_SELECT_SQL = `SELECT c.id, c.parent_customer_id, c.school_parent_customer_id, c.account_role, c.department_code,
            p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
            c.customer_type, c.customer_segment_id, c.price_list_id,
            c.district_id, sd.name AS district_name,
            c.zone_id, sz.name AS zone_name,
            c.location_verified_at,
            cs.code AS segment_code, cs.name AS segment_name,
            pl.name AS price_list_name,
            c.name, c.company_name, c.email, c.phone,
            c.billing_address, c.shipping_address, c.payment_term_id, c.terms_label,
            c.credit_limit::text, c.balance::text, c.is_tax_exempt, c.notes, c.is_active,
            c.customer_code, c.customer_status, c.currency_code, c.opening_balance_invoice_id,
            COALESCE(c.date_joined, c.created_at::date)::text AS date_joined,
            c.referred_by_customer_id,
            ref.company_name AS referred_by_name,
            EXISTS (
              SELECT 1 FROM reseller_permits rp
               WHERE rp.company_id = c.company_id AND rp.customer_id = c.id
                 AND rp.is_active = TRUE
                 AND (rp.expires_at IS NULL OR rp.expires_at >= CURRENT_DATE)
            ) AS tax_exemption_valid,
            (
              SELECT MIN(rp.expires_at)::text FROM reseller_permits rp
               WHERE rp.company_id = c.company_id AND rp.customer_id = c.id
                 AND rp.is_active = TRUE AND rp.expires_at >= CURRENT_DATE
            ) AS tax_exemption_expiry
       FROM customers c
       LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customers ref ON ref.company_id = c.company_id AND ref.id = c.referred_by_customer_id
       LEFT JOIN customer_segments cs ON cs.company_id = c.company_id AND cs.id = c.customer_segment_id
       LEFT JOIN price_lists pl ON pl.company_id = c.company_id AND pl.id = c.price_list_id
       LEFT JOIN school_districts sd ON sd.company_id = c.company_id AND sd.id = c.district_id
       LEFT JOIN school_zones sz ON sz.company_id = c.company_id AND sz.id = c.zone_id`;

export async function getCustomerById(tx: Transaction, companyId: number, customerId: number) {
  const res = await tx.query<any>(
    `${CUSTOMER_SELECT_SQL} WHERE c.company_id = $1 AND c.id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  return mapCustomerRow(res.rows[0]);
}

export async function listCustomers(tx: Transaction, companyId: number, includeInactive = false) {
  const res = await tx.query<any>(
    `${CUSTOMER_SELECT_SQL}
      WHERE c.company_id = $1 ${includeInactive ? '' : 'AND c.is_active = TRUE'}
      ORDER BY LOWER(c.company_name) ASC, c.id ASC`,
    [companyId]
  );
  return res.rows.map(mapCustomerRow);
}

export async function listCustomersPaginated(
  tx: Transaction,
  companyId: number,
  options: {
    includeInactive?: boolean;
    status?: string;
    pagination?: PaginationParams;
  } = {}
): Promise<{ customers: any[]; pagination: PaginationMeta }> {
  const conds = ['c.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (!options.includeInactive) {
    conds.push('c.is_active = TRUE');
  }
  if (options.status && ['active', 'inactive', 'blocked'].includes(options.status)) {
    conds.push(`c.customer_status = $${idx++}`);
    params.push(options.status);
  }
  const pg = options.pagination;
  if (pg?.search) {
    conds.push(
      `(c.company_name ILIKE $${idx} OR c.name ILIKE $${idx} OR COALESCE(c.customer_code, '') ILIKE $${idx} OR COALESCE(c.email, '') ILIKE $${idx} OR COALESCE(c.phone, '') ILIKE $${idx})`
    );
    params.push(`%${pg.search}%`);
    idx++;
  }
  const whereSql = conds.join(' AND ');
  const sortMap: Record<string, string> = {
    companyName: 'LOWER(c.company_name)',
    name: 'LOWER(c.name)',
    balance: 'c.balance',
    customerCode: 'c.customer_code',
    id: 'c.id',
  };
  const sortCol = (pg?.sortBy && sortMap[pg.sortBy]) || 'LOWER(c.company_name)';
  const sortDir = pg?.sortDir === 'DESC' ? 'DESC' : 'ASC';

  const cntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customers c WHERE ${whereSql}`,
    params
  );
  const total = Number(cntRes.rows[0]?.cnt ?? 0);
  const limit = pg?.limit ?? 50;
  const offset = pg?.offset ?? 0;

  const res = await tx.query<any>(
    `${CUSTOMER_SELECT_SQL}
      WHERE ${whereSql}
      ORDER BY ${sortCol} ${sortDir}, c.id ASC
      LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );
  return {
    customers: res.rows.map(mapCustomerRow),
    pagination: buildPaginationMeta(total, limit, offset),
  };
}

export async function getCustomerCreditProfile(
  tx: Transaction,
  companyId: number,
  customerId: number
) {
  const res = await tx.query<{
    id: number;
    company_name: string;
    customer_code: string | null;
    customer_status: string;
    currency_code: string;
    credit_limit: string | null;
    balance: string;
    is_tax_exempt: boolean;
  }>(
    `SELECT id, company_name, customer_code, customer_status, currency_code,
            credit_limit::text, balance::text, is_tax_exempt
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const customer = res.rows[0];
  const exposure = await getCustomerCreditExposure(tx, companyId, customerId);
  const limit4 = customer.credit_limit !== null ? parseDecimal4(customer.credit_limit) : null;
  const available4 = limit4 !== null ? limit4 - exposure.exposure4 : null;

  return {
    customerId,
    customerName: customer.company_name,
    customerCode: customer.customer_code ?? '',
    customerStatus: customer.customer_status,
    currencyCode: exposure.reportingCurrencyCode,
    baseCurrencyCode: exposure.baseCurrencyCode,
    creditLimit: limit4 !== null ? toMoneyNumber(limit4) : null,
    balance: toMoneyNumber(parseDecimal4(customer.balance)),
    openInvoiceBalance: toMoneyNumber(exposure.openInvoiceBalance4),
    unappliedCreditMemos: toMoneyNumber(exposure.unappliedCreditMemos4),
    unappliedReceipts: toMoneyNumber(exposure.unappliedReceipts4),
    exposure: toMoneyNumber(exposure.exposure4),
    reportingExposure: toMoneyNumber(exposure.reportingExposure4),
    reportingOpenInvoiceBalance: toMoneyNumber(exposure.reportingOpenInvoiceBalance4),
    reportingUnappliedCreditMemos: toMoneyNumber(exposure.reportingUnappliedCreditMemos4),
    reportingUnappliedReceipts: toMoneyNumber(exposure.reportingUnappliedReceipts4),
    reportingRate: Number(formatDecimal6(exposure.reportingRate6)),
    reportingRateMode: exposure.reportingRateMode,
    mixedCurrenciesDetected: exposure.mixedCurrenciesDetected,
    availableCredit: available4 !== null ? toMoneyNumber(available4) : null,
    overLimit: limit4 !== null && exposure.exposure4 > limit4,
    creditHold: customer.customer_status === 'blocked',
    isTaxExempt: Boolean(customer.is_tax_exempt),
  };
}

export async function createCustomer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    name: string;
    companyName?: string;
    customerType?: string;
    parentCustomerId?: number | null;
    email?: string | null;
    phone?: string | null;
    billingAddress?: string | null;
    shippingAddress?: string | null;
    terms?: string | null;
    paymentTermId?: number | null;
    creditLimit?: string | number | null;
    isTaxExempt?: boolean;
    currencyCode?: string | null;
    openingBalance?: string | number | null;
    openingBalanceDate?: string | null;
    openingBalanceExchangeRate?: string | number | null;
    notes?: string | null;
    taxRegistrationNumber?: string | null;
    taxJurisdiction?: string | null;
    exemptionCertificateNumber?: string | null;
    exemptionCertificateExpiryDate?: string | null;
    withholdingTaxClassification?: string | null;
    referredByCustomerId?: number | null;
    dateJoined?: string | null;
    districtId?: number | null;
    zoneId?: number | null;
  }
) {
  const name = String(input.name || '').trim();
  const companyName = String(input.companyName || name).trim();
  if (!name) throw new AccountingError(400, 'Customer name is required', 'MISSING_CUSTOMER_NAME');

  const customerType = input.customerType || 'corporate';
  if (!['individual', 'school', 'corporate', 'wholesale', 'government', 'nonprofit', 'reseller'].includes(customerType)) {
    throw new AccountingError(400, `Invalid customerType '${customerType}'`, 'INVALID_CUSTOMER_TYPE');
  }
  const segLink = await resolveCustomerSegmentAndPriceList(tx, companyId, {
    customerType,
    customerSegmentId: (input as any).customerSegmentId ?? null,
    priceListId: (input as any).priceListId ?? null,
  });
  const loc = await validateSchoolLocation(tx, companyId, {
    customerType: segLink.customerType,
    districtId: (input as any).districtId,
    zoneId: (input as any).zoneId,
    requireForSchool: true,
  });

  // Duplicate detection: require company_name, email, or phone uniqueness while
  // allowing distinct companies to share a contact person name (e.g. "John Banda").
  const normalizedEmail = input.email?.trim() || null;
  const normalizedPhone = input.phone?.trim() || null;
  const normalizedTaxReg = input.taxRegistrationNumber?.trim() || null;
  const dupRes = await tx.query<{ id: number; name: string; company_name: string; email: string | null; phone: string | null }>(
    `SELECT id, name, company_name, email, phone
       FROM customers
      WHERE company_id = $1
        AND (
          LOWER(company_name) = LOWER($2)
          OR ($3::VARCHAR IS NOT NULL AND email IS NOT NULL AND LOWER(email) = LOWER($3::VARCHAR))
          OR ($4::VARCHAR IS NOT NULL AND phone IS NOT NULL AND phone = $4::VARCHAR)
          OR ($5::VARCHAR IS NOT NULL AND tax_registration_number IS NOT NULL
              AND tax_registration_number = $5::VARCHAR)
        )
      LIMIT 1`,
    [companyId, companyName, normalizedEmail, normalizedPhone, normalizedTaxReg]
  );
  if (dupRes.rows.length > 0) {
    throw new AccountingError(
      409,
      `Potential duplicate customer found: "${dupRes.rows[0].company_name || dupRes.rows[0].name}" (ID: ${dupRes.rows[0].id})`,
      'DUPLICATE_CUSTOMER'
    );
  }

  const creditLimitStr =
    input.creditLimit !== undefined && input.creditLimit !== null && input.creditLimit !== ''
      ? formatDecimal4(parseDecimal4(input.creditLimit))
      : null;

  const openingBalance4 = parseDecimal4(input.openingBalance ?? 0);
  if (openingBalance4 < 0n) {
    throw new AccountingError(400, 'Opening balance cannot be negative', 'INVALID_OPENING_BALANCE');
  }

  const companyCurrencyRes = input.currencyCode
    ? null
    : await tx.query<{ base_currency: string }>(
        `SELECT base_currency FROM companies WHERE id = $1 LIMIT 1`,
        [companyId]
      );
  const currencyCode = String(
    input.currencyCode || companyCurrencyRes?.rows[0]?.base_currency || 'MWK'
  )
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(currencyCode)) {
    throw new AccountingError(400, 'currencyCode must be a 3-letter ISO code', 'INVALID_CURRENCY');
  }

  // Generate server-side customer code: CUST-{6-digit sequence per company}
  const codeSeq = await tx.query<{ seq: number }>(
    `SELECT COALESCE(MAX(CAST(substring(customer_code from 6) AS INTEGER)), 0) + 1 AS seq
       FROM customers
      WHERE company_id = $1 AND customer_code LIKE 'CUST-%'`,
    [companyId]
  );
  const customerCode = `CUST-${String(codeSeq.rows[0]?.seq ?? 1).padStart(6, '0')}`;

  const dateJoined = input.dateJoined
    ? assertIsoDate(input.dateJoined, 'dateJoined')
    : todayIsoDate();

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO customers (
       company_id, parent_customer_id, customer_type, customer_segment_id, price_list_id, name, company_name, email, phone,
       billing_address, shipping_address, payment_term_id, terms_label, credit_limit,
       is_tax_exempt, notes, customer_code, customer_status, currency_code,
       tax_registration_number, tax_jurisdiction, exemption_certificate_number,
       exemption_certificate_expiry_date, withholding_tax_classification, do_not_contact,
       date_joined, district_id, zone_id, location_verified_at, location_verified_by
     ) VALUES ($1, $2, $3, $24, $25, $4, $5, $6, $7, $8, $9, $10, $11, $12::NUMERIC(19,4), $13, $14, $15, 'active', $21, $16, $17, $18, $19::DATE, $20, $22, $23::DATE, $26, $27, $28, $29)
     RETURNING id`,
    [
      companyId,
      input.parentCustomerId ? Number(input.parentCustomerId) : null,
      segLink.customerType,
      name,
      companyName,
      input.email?.trim() || null,
      input.phone?.trim() || null,
      input.billingAddress?.trim() || null,
      input.shippingAddress?.trim() || null,
      input.paymentTermId ? Number(input.paymentTermId) : null,
      input.terms?.trim() || 'Net 30',
      creditLimitStr,
      Boolean(input.isTaxExempt),
      input.notes?.trim() || null,
      customerCode,
      input.taxRegistrationNumber?.trim() || null,
      input.taxJurisdiction?.trim() || null,
      input.exemptionCertificateNumber?.trim() || null,
      input.exemptionCertificateExpiryDate ?? null,
      input.withholdingTaxClassification?.trim() || null,
      currencyCode,
      Boolean((input as any).doNotContact ?? (input as any).do_not_contact),
      dateJoined,
      segLink.segmentId,
      segLink.priceListId,
      loc.districtId,
      loc.zoneId,
      loc.districtId && loc.zoneId ? new Date().toISOString() : null,
      loc.districtId && loc.zoneId ? actor.userId ?? null : null,
    ]
  );

  const id = Number(ins.rows[0].id);
  if (loc.districtId && loc.zoneId) {
    await recordLocationAudit(tx, companyId, actor, {
      customerId: id,
      previousDistrictId: null,
      newDistrictId: loc.districtId,
      previousZoneId: null,
      newZoneId: loc.zoneId,
      action: 'assigned',
      reason: 'Assigned during customer creation',
    });
  }
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_CREATED',
    tableName: 'customers',
    recordId: id,
    newValues: {
      name,
      companyName,
      customerType: segLink.customerType,
      customerCode,
      customerStatus: 'active',
      dateJoined,
      districtId: loc.districtId,
      zoneId: loc.zoneId,
    },
  });

  // Verbal referral captured during customer registration (§4, §7.2).
  // Invalid referrer → hard error; no eligible campaign → store referred_by_customer_id without failing.
  if (input.referredByCustomerId != null) {
    const referrerCustomerId = Number(input.referredByCustomerId);
    await recordCustomerReferrerOnCreate(tx, companyId, actor, id, referrerCustomerId);
  }

  if (openingBalance4 > 0n) {
    await postCustomerOpeningBalance(tx, companyId, actor, {
      customerId: id,
      customerCode,
      customerName: companyName,
      openingBalance: openingBalance4,
      currencyCode,
      openingDate: input.openingBalanceDate
        ? assertIsoDate(input.openingBalanceDate, 'openingBalanceDate')
        : todayIsoDate(),
      exchangeRate: input.openingBalanceExchangeRate,
      terms: input.terms?.trim() || 'Net 30',
    });
  }

  return getCustomerById(tx, companyId, id);
}

/**
 * D-1 / D-2: convert an onboarding opening balance into a traceable opening
 * invoice and post Dr AR 1100 / Cr Opening Balance Equity 3900 exactly once.
 */
async function postCustomerOpeningBalance(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    customerCode: string;
    customerName: string;
    openingBalance: bigint;
    currencyCode: string;
    openingDate: string;
    exchangeRate?: string | number | null;
    terms: string;
  }
): Promise<void> {
  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const fx = await resolveExchangeRate6(
    tx,
    companyId,
    input.currencyCode,
    ctx.baseCurrency,
    input.openingDate,
    input.exchangeRate
  );
  const base4 = convertForeign4ToBase4(input.openingBalance, fx.rate6, ctx.roundingMode);
  if (base4 <= 0n) {
    throw new AccountingError(400, 'Opening balance is too small to post', 'INVALID_OPENING_BALANCE');
  }

  const baseNumber = `INV-OPEN-${input.customerCode}-${input.openingDate.slice(0, 4)}`;
  let invoiceNumber = baseNumber;
  for (let attempt = 0; attempt < 20; attempt++) {
    const exists = await tx.query<{ id: number }>(
      `SELECT id FROM invoices WHERE company_id = $1 AND invoice_number = $2 LIMIT 1`,
      [companyId, invoiceNumber]
    );
    if (exists.rows.length === 0) break;
    invoiceNumber = `${baseNumber}-${attempt + 2}`;
  }

  const invIns = await tx.query<{ id: number }>(
    `INSERT INTO invoices (
       company_id, invoice_number, customer_id, invoice_date, due_date, terms_label,
       status, is_sales_receipt, is_tax_exempt, subtotal, tax_rate, tax_amount, total,
       total_cost, amount_paid, balance_due, notes,
       currency_code, exchange_rate, foreign_total, foreign_balance_due
     ) VALUES (
       $1, $2, $3, $4::DATE, $4::DATE, $5,
       'sent', FALSE, FALSE, $6::NUMERIC(19,4), 0, 0, $6::NUMERIC(19,4),
       0, 0, $6::NUMERIC(19,4), $7,
       $8, $9::NUMERIC(19,6), $10::NUMERIC(19,4), $10::NUMERIC(19,4)
     ) RETURNING id`,
    [
      companyId,
      invoiceNumber,
      input.customerId,
      input.openingDate,
      input.terms,
      formatDecimal4(base4),
      `Opening balance captured at customer onboarding (${input.customerCode})`,
      fx.currencyCode,
      fx.rateStr,
      formatDecimal4(input.openingBalance),
    ]
  );
  const invoiceId = Number(invIns.rows[0].id);

  await tx.query(
    `INSERT INTO invoice_lines (
       company_id, invoice_id, line_order, description, quantity, rate, amount,
       unit_cost, total_cost, taxable
     ) VALUES ($1, $2, 1, 'Opening Balance', 1, $3::NUMERIC(19,4), $3::NUMERIC(19,4), 0, 0, FALSE)`,
    [companyId, invoiceId, formatDecimal4(base4)]
  );

  const posted = await postJournalEntry(tx, companyId, actor, {
    txnDate: input.openingDate,
    description: `Opening balance for ${input.customerName} (${input.customerCode})`,
    reference: invoiceNumber,
    sourceType: 'opening_balance',
    sourceId: invoiceId,
    idempotencyKey: `opening-balance-${input.customerId}`,
    lines: [
      {
        accountId: ctx.ar1100,
        debit: formatDecimal4(base4),
        credit: '0.0000',
        description: `Opening AR — ${input.customerName}`,
        partyType: 'customer',
        partyId: input.customerId,
      },
      {
        accountId: ctx.openingBalanceEquity3900,
        debit: '0.0000',
        credit: formatDecimal4(base4),
        description: `Opening balance equity — ${input.customerCode}`,
      },
    ],
  });

  await tx.query(
    `UPDATE invoices SET journal_txn_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId, posted.transaction.id]
  );
  await tx.query(
    `UPDATE customers SET opening_balance_invoice_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, input.customerId, invoiceId]
  );
  await recalculateCustomerBalance(tx, companyId, input.customerId);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_OPENING_BALANCE_POSTED',
    tableName: 'invoices',
    recordId: invoiceId,
    newValues: {
      customerId: input.customerId,
      invoiceNumber,
      openingBalance: formatDecimal4(input.openingBalance),
      baseAmount: formatDecimal4(base4),
      currencyCode: fx.currencyCode,
      exchangeRate: fx.rateStr,
      journalTxnId: posted.transaction.id,
    },
  });
}

/**
 * D-10: an is_tax_exempt flag is honored only while an active, non-expired
 * reseller permit exists. The rule can be disabled per company for legacy data.
 */
async function resolveCustomerTaxExemption(
  tx: Transaction,
  companyId: number,
  customerId: number,
  asOfDate: string,
  requested: boolean
): Promise<{ valid: boolean; reason: string | null }> {
  if (!requested) return { valid: false, reason: null };

  const cfgRes = await tx.query<{ require_permit: boolean }>(
    `SELECT require_tax_exemption_permit AS require_permit FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  if (!cfgRes.rows[0]?.require_permit) return { valid: true, reason: null };

  const validPermit = await tx.query<{ id: number }>(
    `SELECT id FROM reseller_permits
      WHERE company_id = $1 AND customer_id = $2 AND is_active = TRUE
        AND (expires_at IS NULL OR expires_at >= $3::DATE)
      LIMIT 1`,
    [companyId, customerId, asOfDate]
  );
  if (validPermit.rows.length > 0) return { valid: true, reason: null };

  const anyPermit = await tx.query<{ id: number }>(
    `SELECT id FROM reseller_permits
      WHERE company_id = $1 AND customer_id = $2 AND is_active = TRUE
      LIMIT 1`,
    [companyId, customerId]
  );
  return {
    valid: false,
    reason: anyPermit.rows.length > 0 ? 'PERMIT_EXPIRED' : 'NO_VALID_PERMIT',
  };
}

export async function updateCustomer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  customerId: number,
  updates: Record<string, any>
) {
  const cur = await tx.query<any>(
    `SELECT * FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, customerId]
  );
  if (cur.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  const row = cur.rows[0];

  const prevName = String(row.name || '').trim();
  const prevCompanyName = String(row.company_name || '').trim();
  const sameBefore = prevName.toLowerCase() === prevCompanyName.toLowerCase();

  let nextName = updates.name !== undefined ? String(updates.name).trim() : prevName;
  let nextCompanyName =
    updates.companyName !== undefined ? String(updates.companyName).trim() : prevCompanyName;

  if (updates.companyName !== undefined && updates.name === undefined && sameBefore) {
    nextName = nextCompanyName;
  } else if (updates.name !== undefined && updates.companyName === undefined && sameBefore) {
    nextCompanyName = nextName;
  }
  if (!nextName && nextCompanyName) nextName = nextCompanyName;
  if (!nextCompanyName && nextName) nextCompanyName = nextName;
  if (!nextName || !nextCompanyName) {
    throw new AccountingError(400, 'Customer name cannot be empty', 'MISSING_CUSTOMER_NAME');
  }

  const companyChanged = nextCompanyName.toLowerCase() !== prevCompanyName.toLowerCase();
  if (companyChanged) {
    const dupCheck = await tx.query<{ id: number; name: string; company_name: string }>(
      `SELECT id, name, company_name
         FROM customers
        WHERE company_id = $1
          AND id <> $2
          AND LOWER(company_name) = LOWER($3)
        LIMIT 1`,
      [companyId, customerId, nextCompanyName]
    );
    if (dupCheck.rows.length > 0) {
      throw new AccountingError(
        409,
        `Another customer already uses that company name: "${dupCheck.rows[0].company_name || dupCheck.rows[0].name}" (ID: ${dupCheck.rows[0].id})`,
        'DUPLICATE_CUSTOMER'
      );
    }
  }

  const nextCreditLimit =
    updates.creditLimit !== undefined
      ? updates.creditLimit === null || updates.creditLimit === ''
        ? null
        : formatDecimal4(parseDecimal4(updates.creditLimit))
      : row.credit_limit;

  let nextStatus = row.customer_status;
  if (updates.customerStatus !== undefined) {
    const requestedStatus = String(updates.customerStatus);
    if (!['active', 'inactive', 'blocked'].includes(requestedStatus)) {
      throw new AccountingError(400, `Invalid customerStatus '${requestedStatus}'`, 'INVALID_CUSTOMER_STATUS');
    }
    nextStatus = requestedStatus;
  }
  if (updates.isActive !== undefined) {
    nextStatus = Boolean(updates.isActive) ? 'active' : 'inactive';
  }
  const nextIsActive =
    updates.isActive !== undefined ? Boolean(updates.isActive) : nextStatus !== 'inactive';

  const nextCurrency = String(updates.currencyCode ?? row.currency_code ?? 'MWK')
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(nextCurrency)) {
    throw new AccountingError(400, 'currencyCode must be a 3-letter ISO code', 'INVALID_CURRENCY');
  }

  const nextDateJoined =
    updates.dateJoined !== undefined && updates.dateJoined !== null && String(updates.dateJoined).trim() !== ''
      ? assertIsoDate(updates.dateJoined, 'dateJoined')
      : row.date_joined || todayIsoDate();

  let nextReferredById: number | null =
    row.referred_by_customer_id !== null && row.referred_by_customer_id !== undefined
      ? Number(row.referred_by_customer_id)
      : null;
  if (updates.referredByCustomerId !== undefined) {
    if (updates.referredByCustomerId === null || updates.referredByCustomerId === '') {
      nextReferredById = null;
    } else {
      const candidateId = Number(updates.referredByCustomerId);
      if (candidateId === customerId) {
        throw new AccountingError(400, 'A customer cannot be referred by themselves', 'REFERRAL_SELF_REFERRAL');
      }
      const refChk = await tx.query<{ id: number }>(
        `SELECT id FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, candidateId]
      );
      if (refChk.rows.length === 0) {
        throw new AccountingError(404, 'Referring customer not found', 'CUSTOMER_NOT_FOUND');
      }
      nextReferredById = candidateId;
    }
  }

  // Business-key duplicate guard on update (email / phone / tax registration),
  // matching createCustomer. DB unique indexes (migration 0131) back this up.
  const nextEmailForDup =
    updates.email !== undefined ? String(updates.email || '').trim() || null : row.email ? String(row.email).trim() || null : null;
  const nextPhoneForDup =
    updates.phone !== undefined ? String(updates.phone || '').trim() || null : row.phone ? String(row.phone).trim() || null : null;
  const nextTaxRegForDup =
    updates.taxRegistrationNumber !== undefined
      ? String(updates.taxRegistrationNumber || '').trim() || null
      : row.tax_registration_number
        ? String(row.tax_registration_number).trim() || null
        : null;
  if (nextEmailForDup || nextPhoneForDup || nextTaxRegForDup) {
    const dupBusRes = await tx.query<{ id: number; company_name: string; name: string }>(
      `SELECT id, company_name, name
         FROM customers
        WHERE company_id = $1
          AND id <> $2
          AND (
            ($3::VARCHAR IS NOT NULL AND email IS NOT NULL AND LOWER(email) = LOWER($3::VARCHAR))
            OR ($4::VARCHAR IS NOT NULL AND phone IS NOT NULL AND phone = $4::VARCHAR)
            OR ($5::VARCHAR IS NOT NULL AND tax_registration_number IS NOT NULL
                AND tax_registration_number = $5::VARCHAR)
          )
        LIMIT 1`,
      [companyId, customerId, nextEmailForDup, nextPhoneForDup, nextTaxRegForDup]
    );
    if (dupBusRes.rows.length > 0) {
      throw new AccountingError(
        409,
        `Another customer already uses that email, phone, or tax registration: "${dupBusRes.rows[0].company_name || dupBusRes.rows[0].name}" (ID: ${dupBusRes.rows[0].id})`,
        'DUPLICATE_CUSTOMER'
      );
    }
  }

  const segUpdatesRequested =
    updates.customerType !== undefined ||
    updates.customerSegmentId !== undefined ||
    updates.priceListId !== undefined;
  const resolvedSeg = segUpdatesRequested
    ? await resolveCustomerSegmentAndPriceList(tx, companyId, {
        customerType: updates.customerType ?? row.customer_type,
        customerSegmentId:
          updates.customerSegmentId !== undefined ? updates.customerSegmentId : row.customer_segment_id,
        priceListId:
          updates.priceListId !== undefined ? updates.priceListId : (updates.customerType !== undefined || updates.customerSegmentId !== undefined ? null : row.price_list_id),
      })
    : {
        customerType: row.customer_type,
        segmentId: row.customer_segment_id ?? null,
        priceListId: row.price_list_id ?? null,
      };

  const prevDistrictId = row.district_id !== null && row.district_id !== undefined ? Number(row.district_id) : null;
  const prevZoneId = row.zone_id !== null && row.zone_id !== undefined ? Number(row.zone_id) : null;
  const locUpdatesRequested = updates.districtId !== undefined || updates.zoneId !== undefined;
  const becomingSchool = row.customer_type !== 'school' && resolvedSeg.customerType === 'school';
  const nextLoc =
    locUpdatesRequested || becomingSchool
      ? await validateSchoolLocation(tx, companyId, {
          customerType: resolvedSeg.customerType,
          districtId: updates.districtId !== undefined ? updates.districtId : prevDistrictId,
          zoneId: updates.zoneId !== undefined ? updates.zoneId : prevZoneId,
          requireForSchool: becomingSchool || (prevDistrictId !== null && prevZoneId !== null),
        })
      : { districtId: prevDistrictId, zoneId: prevZoneId };
  const locChanged = nextLoc.districtId !== prevDistrictId || nextLoc.zoneId !== prevZoneId;
  const nextVerifiedAt =
    locChanged && nextLoc.districtId && nextLoc.zoneId
      ? new Date().toISOString()
      : row.location_verified_at || null;
  const nextVerifiedBy =
    locChanged && nextLoc.districtId && nextLoc.zoneId
      ? actor.userId ?? null
      : row.location_verified_by || null;

  await tx.query(
    `UPDATE customers
        SET name = $3,
            company_name = $4,
            customer_type = $5,
            customer_segment_id = $24,
            price_list_id = $25,
            email = $6,
            phone = $7,
            billing_address = $8,
            shipping_address = $9,
            terms_label = $10,
            credit_limit = $11::NUMERIC(19,4),
            is_tax_exempt = $12,
            notes = $13,
            is_active = $14,
            customer_status = $15,
            currency_code = $16,
            tax_registration_number = $17,
            tax_jurisdiction = $18,
            exemption_certificate_number = $19,
            exemption_certificate_expiry_date = $20::DATE,
            withholding_tax_classification = $21,
            date_joined = $22::DATE,
            referred_by_customer_id = $23,
            district_id = $26,
            zone_id = $27,
            location_verified_at = $28,
            location_verified_by = $29
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      customerId,
      nextName,
      nextCompanyName,
      resolvedSeg.customerType,
      updates.email !== undefined ? updates.email?.trim() || null : row.email,
      updates.phone !== undefined ? updates.phone?.trim() || null : row.phone,
      updates.billingAddress !== undefined ? updates.billingAddress?.trim() || null : row.billing_address,
      updates.shippingAddress !== undefined ? updates.shippingAddress?.trim() || null : row.shipping_address,
      updates.terms !== undefined ? updates.terms?.trim() || 'Net 30' : row.terms_label,
      nextCreditLimit,
      updates.isTaxExempt !== undefined ? Boolean(updates.isTaxExempt) : row.is_tax_exempt,
      updates.notes !== undefined ? updates.notes?.trim() || null : row.notes,
      nextIsActive,
      nextStatus,
      nextCurrency,
      updates.taxRegistrationNumber !== undefined
        ? updates.taxRegistrationNumber?.trim() || null
        : row.tax_registration_number,
      updates.taxJurisdiction !== undefined
        ? updates.taxJurisdiction?.trim() || null
        : row.tax_jurisdiction,
      updates.exemptionCertificateNumber !== undefined
        ? updates.exemptionCertificateNumber?.trim() || null
        : row.exemption_certificate_number,
      updates.exemptionCertificateExpiryDate !== undefined
        ? updates.exemptionCertificateExpiryDate || null
        : row.exemption_certificate_expiry_date,
      updates.withholdingTaxClassification !== undefined
        ? updates.withholdingTaxClassification?.trim() || null
        : row.withholding_tax_classification,
      nextDateJoined,
      nextReferredById,
      resolvedSeg.segmentId,
      resolvedSeg.priceListId,
      nextLoc.districtId,
      nextLoc.zoneId,
      nextVerifiedAt,
      nextVerifiedBy,
    ]
  );

  if (locChanged && nextLoc.districtId && nextLoc.zoneId) {
    await recordLocationAudit(tx, companyId, actor, {
      customerId,
      previousDistrictId: prevDistrictId,
      newDistrictId: nextLoc.districtId,
      previousZoneId: prevZoneId,
      newZoneId: nextLoc.zoneId,
      action: prevDistrictId === null || prevZoneId === null ? 'assigned' : 'changed',
      reason: updates.locationChangeReason || 'Updated via customer record',
    });
  }

  if (nextReferredById != null && nextReferredById !== (row.referred_by_customer_id ?? null)) {
    await recordCustomerReferrerOnCreate(tx, companyId, actor, customerId, nextReferredById);
  }

  if (nextCompanyName !== row.company_name || nextName !== row.name) {
    await tx.query(
      `UPDATE printing_jobs
          SET customer_name = CASE
            WHEN customer_name LIKE $4 || ' — %'
              THEN $3 || SUBSTRING(customer_name FROM LENGTH($4) + 1)
            WHEN customer_name LIKE $5 || ' — %'
              THEN $3 || SUBSTRING(customer_name FROM LENGTH($5) + 1)
            ELSE $3
          END
        WHERE company_id = $1
          AND customer_id = $2`,
      [companyId, customerId, nextCompanyName, row.company_name, row.name]
    );

    await tx.query(
      `UPDATE bank_transactions
          SET payee = $3
        WHERE company_id = $1
          AND customer_id = $2
          AND (
            payee = $4
            OR payee = $5
            OR txn_type IN ('Sales Receipt', 'Payment', 'POS Sale')
            OR category = 'POS Refund'
          )`,
      [companyId, customerId, nextCompanyName, row.company_name, row.name]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_UPDATED',
    tableName: 'customers',
    recordId: customerId,
    oldValues: {
      name: row.name,
      companyName: row.company_name,
      terms: row.terms_label,
      isActive: row.is_active,
      customerStatus: row.customer_status,
      creditLimit: row.credit_limit,
    },
    newValues: {
      ...updates,
      name: nextName,
      companyName: nextCompanyName,
      customerStatus: nextStatus,
      creditLimit: nextCreditLimit,
    },
  });

  return getCustomerById(tx, companyId, customerId);
}

export async function listResellerPermits(tx: Transaction, companyId: number, customerId?: number) {
  const res = await tx.query<{
    id: number;
    customer_id: number;
    customer_name: string;
    jurisdiction: string;
    permit_number: string;
    issued_at: string | null;
    expires_at: string | null;
    last_verified_at: string | null;
    notes: string | null;
    is_active: boolean;
  }>(
    `SELECT rp.id, rp.customer_id, c.company_name AS customer_name, rp.jurisdiction,
            rp.permit_number, rp.issued_at::text, rp.expires_at::text, rp.last_verified_at::text,
            rp.notes, rp.is_active
       FROM reseller_permits rp
       JOIN customers c ON c.company_id = rp.company_id AND c.id = rp.customer_id
      WHERE rp.company_id = $1 ${customerId ? 'AND rp.customer_id = $2' : ''}
      ORDER BY rp.id DESC`,
    customerId ? [companyId, customerId] : [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    jurisdiction: r.jurisdiction,
    permitNumber: r.permit_number,
    issuedAt: r.issued_at,
    expiresAt: r.expires_at,
    lastVerifiedAt: r.last_verified_at,
    notes: r.notes,
    isActive: Boolean(r.is_active),
  }));
}

export async function createResellerPermit(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    jurisdiction: string;
    permitNumber: string;
    issuedAt?: string | null;
    expiresAt?: string | null;
    notes?: string | null;
  }
) {
  const ins = await tx.query<{ id: number }>(
    `INSERT INTO reseller_permits (
       company_id, customer_id, jurisdiction, permit_number, issued_at, expires_at,
       last_verified_at, verified_by, notes
     ) VALUES ($1, $2, $3, $4, $5::DATE, $6::DATE, NOW(), $7, $8)
     RETURNING id`,
    [
      companyId,
      Number(input.customerId),
      String(input.jurisdiction || 'ZRA').trim(),
      String(input.permitNumber || '').trim(),
      input.issuedAt || null,
      input.expiresAt || null,
      actor.userId,
      input.notes?.trim() || null,
    ]
  );
  await tx.query(`UPDATE customers SET is_tax_exempt = TRUE WHERE company_id = $1 AND id = $2`, [
    companyId,
    Number(input.customerId),
  ]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'RESELLER_PERMIT_ADDED',
    tableName: 'reseller_permits',
    recordId: Number(ins.rows[0].id),
    newValues: input,
  });
  const all = await listResellerPermits(tx, companyId, Number(input.customerId));
  return all.find(p => p.id === Number(ins.rows[0].id))!;
}

// ============================================================================
// INVOICING & SALES RECEIPTS (GL + Perpetual Inventory + FX + Voiding)
// ============================================================================

export interface InvoiceLineInput {
  itemId?: number | null;
  variantId?: number | null;
  variantName?: string | null;
  description: string;
  quantity: string | number;
  rate: string | number;
  unitCost?: string | number | null;
  taxable?: boolean;
  incomeAccountId?: number | null;
  classId?: number | null;
  salesOrderLineId?: number | null;
  workOrderId?: number | null;
  deliveryNoteId?: number | null;
  skipStockOnHandDeductionQty6?: bigint | number | string;
  priceOverride?: boolean;
}

export interface CreateInvoiceInput {
  customerId: number;
  branchId?: number | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  terms?: string | null;
  poNumber?: string | null;
  isSalesReceipt?: boolean;
  isTaxExempt?: boolean;
  creditOverrideReason?: string | null;
  contractOverrideReason?: string | null;
  taxRate?: string | number | null;
  taxCodeId?: number | null;
  depositToAccountId?: number | null;
  currencyCode?: string | null;
  exchangeRate?: string | number | null;
  sourceEstimateId?: number | null;
  notes?: string | null;
  idempotencyKey?: string | null;
  discountType?: 'amount' | 'percent' | null;
  discountValue?: string | number | null;
  discountAmount?: string | number | null;
  otherCharges?: string | number | null;
  applyReferralDiscount?: boolean;
  referralCode?: string | null;
  systemAllowPreDelivery?: boolean;
  /** Internal server-only flag set solely by convertQuoteToInvoice after confirming quote.status === 'accepted'. */
  systemPreserveAcceptedQuotePrices?: boolean;
  lines: InvoiceLineInput[];
}

export async function getInvoiceDefaults(
  tx: Transaction,
  companyId: number,
  customerId?: number | null,
  asOfDate?: string
) {
  const effectiveDate = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : todayIsoDate();
  const compRes = await tx.query<{
    base_currency: string;
    sales_tax_rate: string;
    require_tax_exemption_permit: boolean;
  }>(
    `SELECT base_currency, COALESCE(sales_tax_rate, 0)::text AS sales_tax_rate,
            COALESCE(require_tax_exemption_permit, FALSE) AS require_tax_exemption_permit
       FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const comp = compRes.rows[0];
  const baseCurrency = String(comp?.base_currency || 'MWK').trim().toUpperCase() || 'MWK';
  const companyTaxRate = Number(comp?.sales_tax_rate ?? 0);
  const defaultTermsDays = await getConfiguredPaymentTermsDays(tx, companyId, 30);

  let resolvedCurrency = baseCurrency;
  let resolvedRate6 = 1000000n;
  let resolvedRateStr = '1.000000';
  let fxMissing = false;
  let customerTerms = 'Net 30';
  let isTaxExempt = false;
  let taxExemptionReason: string | null = null;
  let customerStatus: string | null = null;
  let customerName: string | null = null;

  if (customerId != null && Number.isInteger(Number(customerId)) && Number(customerId) > 0) {
    const custRes = await tx.query<{
      id: number;
      company_name: string;
      currency_code: string | null;
      terms_label: string | null;
      is_tax_exempt: boolean;
      customer_status: string;
    }>(
      `SELECT id, company_name, currency_code, terms_label, is_tax_exempt, customer_status
         FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(customerId)]
    );
    if (custRes.rows.length > 0) {
      const cust = custRes.rows[0];
      customerName = cust.company_name;
      customerStatus = cust.customer_status;
      customerTerms = cust.terms_label || 'Net 30';
      resolvedCurrency = String(cust.currency_code || baseCurrency).trim().toUpperCase() || baseCurrency;
      const ex = await resolveCustomerTaxExemption(tx, companyId, Number(customerId), effectiveDate, Boolean(cust.is_tax_exempt));
      isTaxExempt = ex.valid;
      taxExemptionReason = ex.reason;
      if (resolvedCurrency !== baseCurrency) {
        try {
          const fx = await resolveExchangeRate6(tx, companyId, resolvedCurrency, baseCurrency, effectiveDate);
          resolvedRate6 = fx.rate6;
          resolvedRateStr = fx.rateStr;
        } catch {
          fxMissing = true;
        }
      }
    }
  }

  return {
    customerId: customerId ?? null,
    customerName,
    customerStatus,
    baseCurrency,
    currencyCode: resolvedCurrency,
    exchangeRate: Number(resolvedRateStr),
    exchangeRateExact: resolvedRateStr,
    fxMissing,
    companyDefaultTaxRate: companyTaxRate,
    taxRate: isTaxExempt ? 0 : companyTaxRate,
    isTaxExempt,
    taxExemptionReason,
    terms: customerTerms,
    defaultTermsDays,
    invoiceDate: effectiveDate,
    dueDate: addDaysToIso(effectiveDate, defaultTermsDays),
  };
}

async function adjustLocationStockBalanceForDeduction(
  tx: Transaction,
  companyId: number,
  itemId: number,
  variantId: number | null,
  deducted6: bigint
): Promise<Array<{ location: string; qty: string }>> {
  if (deducted6 <= 0n) return [];
  let remaining6 = deducted6;
  const balRes = await tx.query<{ id: number; location: string; qty: string }>(
    `SELECT id, location, qty::text
       FROM stock_balances
      WHERE company_id = $1
        AND item_id = $2
        AND COALESCE(variant_id, 0) = COALESCE($3, 0)
      ORDER BY qty DESC, id ASC
      FOR UPDATE`,
    [companyId, itemId, variantId]
  );
  if (balRes.rows.length === 0) {
    // Legacy item with no location breakdown: create the home-location row at
    // the post-deduction on_hand so SUM(stock_balances) stays equal to it.
    const itemRes = await tx.query<{ on_hand: string; location: string | null }>(
      `SELECT on_hand::text, location FROM inventory_items WHERE company_id = $1 AND id = $2`,
      [companyId, itemId]
    );
    if (itemRes.rows.length === 0) return [];
    const loc = itemRes.rows[0].location || 'Main';
    await tx.query(
      `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty)
       VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6))`,
      [
        companyId,
        itemId,
        variantId,
        loc,
        itemRes.rows[0].on_hand,
      ]
    );
    return [{ location: loc, qty: formatDecimal6(deducted6) }];
  }
  const allocations: Array<{ location: string; qty: string }> = [];
  for (let idx = 0; idx < balRes.rows.length && remaining6 > 0n; idx++) {
    const row = balRes.rows[idx];
    const rowQty6 = parseDecimal6(row.qty);
    const take6 = idx === balRes.rows.length - 1 ? remaining6 : rowQty6 >= remaining6 ? remaining6 : rowQty6;
    const next6 = rowQty6 > take6 ? rowQty6 - take6 : 0n;
    await tx.query(
      `UPDATE stock_balances SET qty = $3::NUMERIC(19,6), updated_at = NOW() WHERE company_id = $1 AND id = $2`,
      [companyId, Number(row.id), formatDecimal6(next6)]
    );
    if (take6 > 0n) {
      allocations.push({ location: row.location || 'Main', qty: formatDecimal6(take6) });
    }
    remaining6 -= take6;
  }
  return allocations;
}

export async function consumeLineInventory(
  tx: Transaction,
  companyId: number,
  sourceType: 'invoice' | 'sales_receipt',
  sourceId: number,
  line: {
    itemId: number;
    variantId: number | null;
    quantity6: bigint;
    explicitUnitCost6: bigint;
    skipStockOnHandDeductionQty6?: bigint;
  }
): Promise<{
  itemType: string;
  incomeAccountId: number;
  cogsAccountId: number;
  assetAccountId: number;
  lineUnitCost6: bigint;
  lineTotalCost4: bigint;
  inventoryCredit4: bigint;
}> {
  const itemRes = await tx.query<{
    id: number;
    name: string;
    item_type: string;
    is_stock_managed: boolean;
    unit_cost: string;
    avg_cost: string;
    on_hand: string;
    reserved_qty: string;
    conversion_factor: string;
    asset_account_id: number;
    cogs_account_id: number;
    income_account_id: number;
  }>(
    `SELECT id, name, item_type, COALESCE(is_stock_managed, FALSE) AS is_stock_managed,
            unit_cost::text, avg_cost::text, on_hand::text,
            COALESCE(reserved_qty, 0)::text AS reserved_qty,
            conversion_factor::text, asset_account_id, cogs_account_id, income_account_id
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, line.itemId]
  );
  if (itemRes.rows.length === 0) {
    throw new AccountingError(404, `Inventory item ${line.itemId} not found`, 'ITEM_NOT_FOUND');
  }
  const item = itemRes.rows[0];
  if (item.item_type === 'raw_material') {
    throw new AccountingError(
      400,
      `Raw material "${item.name}" is for internal production only and cannot be invoiced.`,
      'RAW_MATERIAL_NOT_INVOICEABLE'
    );
  }

  const avgCost6 = parseDecimal6(item.avg_cost || '0');
  let unitCost6 = line.explicitUnitCost6 > 0n ? line.explicitUnitCost6 : (avgCost6 > 0n ? avgCost6 : parseDecimal6(item.unit_cost));
  let inventoryCredit4 = 0n;

  const isStockedFinishedOrRetail =
    item.item_type === 'stationery' ||
    (item.item_type === 'printed_product' && isStockManagedCategory(item.item_type, item.is_stock_managed));

  if (isStockedFinishedOrRetail) {
    const skipOnHand6 = line.skipStockOnHandDeductionQty6 ?? 0n;
    const deductOnHand6 = line.quantity6 > skipOnHand6 ? line.quantity6 - skipOnHand6 : 0n;

    if (line.variantId) {
      const vRes = await tx.query<{ id: number; on_hand: string; reserved_qty: string; unit_cost: string }>(
        `SELECT id, on_hand::text, COALESCE(reserved_qty, 0)::text AS reserved_qty, unit_cost::text
           FROM item_variants WHERE company_id = $1 AND id = $2 AND item_id = $3 FOR UPDATE`,
        [companyId, line.variantId, line.itemId]
      );
      if (vRes.rows.length === 0) throw new AccountingError(404, `Item variant ${line.variantId} not found`);
      const v = vRes.rows[0];
      if (parseDecimal6(v.unit_cost) > 0n && line.explicitUnitCost6 === 0n) {
        unitCost6 = parseDecimal6(v.unit_cost);
      }
      if (deductOnHand6 > 0n) {
        const prevVarOnHand6 = parseDecimal6(v.on_hand);
        const prevVarReserved6 = parseDecimal6(v.reserved_qty);
        const availVar6 = prevVarOnHand6 - prevVarReserved6;
        if (availVar6 < deductOnHand6) {
          throw new AccountingError(
            409,
            `Insufficient available stock on variant for "${item.name}" (available: ${formatDecimal6(availVar6)})`,
            prevVarReserved6 > 0n ? 'INSUFFICIENT_AVAILABLE_STOCK' : 'INSUFFICIENT_STOCK'
          );
        }
        const nextVarOnHand6 = prevVarOnHand6 - deductOnHand6;
        await tx.query(
          `UPDATE item_variants SET on_hand = $4::NUMERIC(19,6) WHERE company_id = $1 AND id = $2 AND item_id = $3`,
          [companyId, line.variantId, line.itemId, formatDecimal6(nextVarOnHand6)]
        );
      }
    }

    if (deductOnHand6 > 0n) {
      const prevOnHand6 = parseDecimal6(item.on_hand);
      const prevReserved6 = parseDecimal6(item.reserved_qty);
      const availOnHand6 = prevOnHand6 - prevReserved6;
      if (availOnHand6 < deductOnHand6) {
        throw new AccountingError(
          409,
          `Insufficient available stock on hand for "${item.name}" (on hand: ${formatDecimal6(prevOnHand6)}, reserved: ${formatDecimal6(prevReserved6)})`,
          prevReserved6 > 0n ? 'INSUFFICIENT_AVAILABLE_STOCK' : 'INSUFFICIENT_STOCK'
        );
      }
      // Authoritative COGS for stocked goods is the FIFO cost of the lots sold.
      const fifoIssue = await allocateFifoForIssue(tx, companyId, null, {
        itemId: line.itemId,
        quantityBase: formatDecimal6(deductOnHand6),
        sourceType: sourceType,
        sourceId: sourceId,
      });
      const fifoUnitCost6 = parseDecimal6(fifoIssue.unitCostBase);
      if (line.explicitUnitCost6 === 0n && fifoUnitCost6 > 0n) {
        unitCost6 = fifoUnitCost6;
      }
      const nextOnHand6 = prevOnHand6 - deductOnHand6;
      await tx.query(
        `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
        [companyId, line.itemId, formatDecimal6(nextOnHand6)]
      );
      const locationAllocs = await adjustLocationStockBalanceForDeduction(tx, companyId, line.itemId, line.variantId, deductOnHand6);

      const singleLotId = fifoIssue.allocations.length === 1 ? fifoIssue.allocations[0].lotId : null;
      await tx.query(
        `INSERT INTO inventory_movements (
           company_id, item_id, variant_id, movement_type, quantity_delta, unit_cost,
           balance_qty, balance_avg_cost, source_type, source_id, lot_id, location, location_allocations
         ) VALUES ($1, $2, $3, 'sale', $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,6), $5::NUMERIC(19,6), $7, $8, $9, $10, $11::JSONB)`,
        [
          companyId,
          line.itemId,
          line.variantId,
          formatDecimal6(-deductOnHand6),
          formatDecimal6(unitCost6),
          formatDecimal6(nextOnHand6),
          sourceType,
          sourceId,
          singleLotId,
          locationAllocs[0]?.location || 'Main',
          JSON.stringify(locationAllocs),
        ]
      );
    }

    const lineCost4 = divRoundBigInt(line.quantity6 * unitCost6, 100000000n, 'HALF_EVEN');
    inventoryCredit4 = lineCost4;

    return {
      itemType: item.item_type,
      incomeAccountId: Number(item.income_account_id),
      cogsAccountId: Number(item.cogs_account_id),
      assetAccountId: Number(item.asset_account_id),
      lineUnitCost6: unitCost6,
      lineTotalCost4: lineCost4,
      inventoryCredit4,
    };
  }

  // printed_product or printing_service: check BOM raw materials to compute & consume exact usage
  const allBomRes = await tx.query<{ parent_variant_id: number | null; raw_material_item_id: number; quantity_per_unit: string }>(
    `SELECT parent_variant_id, raw_material_item_id, quantity_per_unit::text
       FROM item_bom_components
      WHERE company_id = $1 AND parent_item_id = $2
        AND ($3::BIGINT IS NULL AND parent_variant_id IS NULL OR parent_variant_id = $3 OR parent_variant_id IS NULL)
      ORDER BY id ASC`,
    [companyId, line.itemId, line.variantId]
  );
  const effectiveBomRows = selectEffectiveBomRows(allBomRes.rows, line.variantId);

  if (effectiveBomRows.length > 0) {
    let computedUnitCost6 = 0n;
    let totalConsumedCost4 = 0n;

    for (const comp of effectiveBomRows) {
      const rmRes = await tx.query<{
        id: number;
        name: string;
        purchase_unit_cost: string;
        avg_cost: string;
        unit_cost: string;
        on_hand: string;
        reserved_qty: string;
        conversion_factor: string;
      }>(
        `SELECT id, name,
                COALESCE(purchase_unit_cost, 0)::text AS purchase_unit_cost,
                COALESCE(avg_cost, 0)::text AS avg_cost,
                unit_cost::text, on_hand::text,
                COALESCE(reserved_qty, 0)::text AS reserved_qty, conversion_factor::text
           FROM inventory_items
          WHERE company_id = $1 AND id = $2
          FOR UPDATE`,
        [companyId, Number(comp.raw_material_item_id)]
      );
      if (rmRes.rows.length === 0) continue;
      const rm = rmRes.rows[0];
      const rmUsageCost6 = resolveRawMaterialUsageUnitCost6({
        purchaseUnitCost6: parseDecimal6(rm.purchase_unit_cost || '0'),
        avgCost6: parseDecimal6(rm.avg_cost || '0'),
        unitCost6: parseDecimal6(rm.unit_cost || '0'),
        conversionFactor6: parseDecimal6(rm.conversion_factor || '1'),
      });
      const bomQty6 = parseDecimal6(comp.quantity_per_unit);

      // Raw material on_hand is tracked canonically in usage/inventory units (e.g. Sheets, Impressions).
      const totalUsage6 = divRoundBigInt(line.quantity6 * bomQty6, 1000000n, 'HALF_EVEN');
      const rmOnHand6 = parseDecimal6(rm.on_hand);
      const rmReserved6 = parseDecimal6(rm.reserved_qty);
      const rmAvailable6 = rmOnHand6 - rmReserved6;
      if (rmReserved6 > 0n && rmAvailable6 < totalUsage6) {
        throw new AccountingError(
          409,
          `Raw material "${rm.name}" has insufficient unreserved stock (available: ${formatDecimal6(rmAvailable6)}, required: ${formatDecimal6(totalUsage6)})`,
          'INSUFFICIENT_AVAILABLE_STOCK'
        );
      }
      const nextRmOnHand6 = rmOnHand6 >= totalUsage6 ? rmOnHand6 - totalUsage6 : 0n;
      const actualDeducted6 = rmOnHand6 - nextRmOnHand6;

      if (actualDeducted6 > 0n) {
        // FIFO allocation is authoritative for BOM material consumption too, so
        // the lot ledger and on_hand never diverge on invoiced printing jobs.
        const fifoConsume = await allocateFifoForIssue(tx, companyId, null, {
          itemId: Number(rm.id),
          quantityBase: formatDecimal6(actualDeducted6),
          sourceType,
          sourceId,
        });
        const fifoUnit6 = parseDecimal6(fifoConsume.unitCostBase);
        computedUnitCost6 += divRoundBigInt(fifoUnit6 * bomQty6, 1000000n, 'HALF_EVEN');
        await tx.query(
          `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
          [companyId, Number(rm.id), formatDecimal6(nextRmOnHand6)]
        );
        const rmLocAllocs = await adjustLocationStockBalanceForDeduction(tx, companyId, Number(rm.id), null, actualDeducted6);
        await tx.query(
          `INSERT INTO inventory_movements (
             company_id, item_id, movement_type, quantity_delta, unit_cost,
             balance_qty, balance_avg_cost, source_type, source_id, location, location_allocations
           ) VALUES ($1, $2, 'production_consume', $3::NUMERIC(19,6), $4::NUMERIC(19,6), $5::NUMERIC(19,6), $4::NUMERIC(19,6), $6, $7, $8, $9::JSONB)`,
          [
            companyId,
            Number(rm.id),
            formatDecimal6(-actualDeducted6),
            formatDecimal6(fifoUnit6),
            formatDecimal6(nextRmOnHand6),
            sourceType,
            sourceId,
            rmLocAllocs[0]?.location || 'Main',
            JSON.stringify(rmLocAllocs),
          ]
        );
        totalConsumedCost4 += parseDecimal4(fifoConsume.totalCost);
      } else {
        computedUnitCost6 += divRoundBigInt(rmUsageCost6 * bomQty6, 1000000n, 'HALF_EVEN');
      }
    }

    if (line.explicitUnitCost6 === 0n && computedUnitCost6 > 0n) {
      unitCost6 = computedUnitCost6;
    }
    const lineCost4 = divRoundBigInt(line.quantity6 * unitCost6, 100000000n, 'HALF_EVEN');
    return {
      itemType: item.item_type,
      incomeAccountId: Number(item.income_account_id),
      cogsAccountId: Number(item.cogs_account_id),
      assetAccountId: Number(item.asset_account_id),
      lineUnitCost6: unitCost6,
      lineTotalCost4: lineCost4,
      inventoryCredit4: totalConsumedCost4,
    };
  }

  if (line.explicitUnitCost6 === 0n && unitCost6 === 0n) {
    const authCost = await resolveAuthoritativeItemCost(tx, companyId, line.itemId, 'HALF_EVEN', line.variantId);
    unitCost6 = parseDecimal6(authCost.effectiveUnitCost);
  }
  const fallbackCost4 = divRoundBigInt(line.quantity6 * unitCost6, 100000000n, 'HALF_EVEN');
  return {
    itemType: item.item_type,
    incomeAccountId: Number(item.income_account_id),
    cogsAccountId: Number(item.cogs_account_id),
    assetAccountId: Number(item.asset_account_id),
    lineUnitCost6: unitCost6,
    lineTotalCost4: fallbackCost4,
    inventoryCredit4: 0n,
  };
}

export async function syncOverdueInvoices(tx: Transaction, companyId: number): Promise<number> {
  const upd = await tx.query<{ id: number }>(
    `UPDATE invoices
        SET status = 'overdue'
      WHERE company_id = $1
        AND is_sales_receipt = FALSE
        AND status IN ('sent', 'partial')
        AND balance_due > 0
        AND due_date < CURRENT_DATE
        AND disputed_at IS NULL
      RETURNING id`,
    [companyId]
  );
  return upd.rows.length;
}

const INVOICE_HEADER_SELECT_SQL = `SELECT i.id, i.company_id, i.invoice_number, i.customer_id, i.branch_id,
            c.company_name AS customer_name, c.name AS customer_contact,
            c.customer_code, c.account_role, c.department_code,
            c.billing_address AS customer_billing_address, c.phone AS customer_phone,
            p.company_name AS parent_school_name, p.billing_address AS parent_billing_address, p.phone AS parent_phone,
            cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone,
            i.invoice_date::text, i.due_date::text,
            i.terms_label, i.po_number, i.status, i.is_sales_receipt, i.is_tax_exempt,
            i.currency_code, i.exchange_rate::text, i.foreign_total::text, i.foreign_balance_due::text,
            i.subtotal::text, COALESCE(i.gross_subtotal, i.subtotal)::text AS gross_subtotal,
            i.discount_type, i.discount_value::text,
            COALESCE(i.discount_amount, 0)::text AS discount_amount,
            COALESCE(i.other_charges, 0)::text AS other_charges,
            COALESCE(i.referral_discount_amount, 0)::text AS referral_discount_amount,
            i.referral_code_id, i.referral_attribution_id, i.referral_event_id,
            i.tax_rate::text, i.tax_amount::text, i.total::text,
            i.total_cost::text, i.gross_profit::text, i.amount_paid::text, i.balance_due::text,
            COALESCE(i.deposit_applied_amount, 0)::text AS deposit_applied_amount,
            COALESCE(i.write_off_amount, 0)::text AS write_off_amount,
            i.write_off_reason, i.write_off_journal_id,
            i.disputed_at::text AS disputed_at, i.dispute_reason,
            i.journal_txn_id, i.deposit_to_account_id, i.source_estimate_id, i.notes,
            i.created_at::text
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customer_branches cb ON cb.company_id = i.company_id AND cb.id = i.branch_id`;

async function hydrateInvoiceRows(tx: Transaction, companyId: number, rows: any[]) {
  if (rows.length === 0) return [];
  const ids = rows.map(r => Number(r.id));

  const missingBranchCustIds = Array.from(
    new Set(
      rows
        .filter(r => r.branch_id == null && extractBranchNameFromNotes(r.notes))
        .map(r => Number(r.customer_id))
    )
  );
  const fallbackBranchesByCustAndName = new Map<string, any>();
  if (missingBranchCustIds.length > 0) {
    const fbRes = await tx.query<any>(
      `SELECT id, customer_id, branch_name, branch_code, address, phone
         FROM customer_branches
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])`,
      [companyId, missingBranchCustIds]
    );
    for (const b of fbRes.rows) {
      fallbackBranchesByCustAndName.set(
        `${Number(b.customer_id)}:${String(b.branch_name || '').trim().toLowerCase()}`,
        b
      );
    }
  }

  const linesRes = await tx.query<any>(
    `SELECT id, invoice_id, line_order, item_id, variant_id, variant_name, description,
            quantity::text, rate::text, amount::text, unit_cost::text, total_cost::text, taxable, class_id,
            list_price::text, applied_price_list_id, applied_pricing_rule_id,
            applied_price_source, applied_rule_name, applied_discount_pct::text
       FROM invoice_lines
      WHERE company_id = $1 AND invoice_id = ANY($2::BIGINT[])
      ORDER BY invoice_id ASC, line_order ASC, id ASC`,
    [companyId, ids]
  );

  const linesByInv = new Map<number, any[]>();
  for (const l of linesRes.rows) {
    const invId = Number(l.invoice_id);
    const list = linesByInv.get(invId) ?? [];
    list.push({
      id: Number(l.id),
      lineOrder: Number(l.line_order),
      itemId: l.item_id !== null ? Number(l.item_id) : null,
      variantId: l.variant_id !== null ? Number(l.variant_id) : null,
      variantName: l.variant_name,
      description: l.description,
      quantity: Number(l.quantity),
      rate: toMoneyNumber(parseDecimal4(l.rate)),
      amount: toMoneyNumber(parseDecimal4(l.amount)),
      unitCost: Number(l.unit_cost),
      totalCost: toMoneyNumber(parseDecimal4(l.total_cost)),
      taxable: Boolean(l.taxable),
      listPrice: l.list_price != null ? toMoneyNumber(parseDecimal4(l.list_price)) : null,
      appliedPriceListId: l.applied_price_list_id != null ? Number(l.applied_price_list_id) : null,
      appliedPricingRuleId: l.applied_pricing_rule_id != null ? Number(l.applied_pricing_rule_id) : null,
      appliedPriceSource: l.applied_price_source || null,
      appliedRuleName: l.applied_rule_name || null,
      appliedDiscountPct: l.applied_discount_pct != null ? Number(l.applied_discount_pct) : null,
    });
    linesByInv.set(invId, list);
  }

  return rows.map(r => {
    const noteBranchName = r.branch_name ? null : extractBranchNameFromNotes(r.notes);
    const fbBranch =
      !r.branch_name && noteBranchName
        ? fallbackBranchesByCustAndName.get(`${Number(r.customer_id)}:${noteBranchName.toLowerCase()}`)
        : null;
    const branchId = r.branch_id !== null ? Number(r.branch_id) : fbBranch ? Number(fbBranch.id) : null;
    const branchName = r.branch_name || fbBranch?.branch_name || noteBranchName || null;
    const branchCode = r.branch_code || fbBranch?.branch_code || null;
    const branchAddress = r.branch_address || fbBranch?.address || null;
    const branchPhone = r.branch_phone || fbBranch?.phone || null;
    const isDept = r.account_role === 'department' || r.account_role === 'legacy_sub';
    const departmentName = isDept ? r.customer_name : null;
    const departmentCode = r.department_code || null;

    return {
      id: Number(r.id),
      company_id: Number(r.company_id),
      invoice_number: r.invoice_number,
      invoiceNumber: r.invoice_number,
      customer_id: Number(r.customer_id),
      customerId: Number(r.customer_id),
      customer_name: r.customer_name,
      customerName: r.customer_name,
      customerCode: r.customer_code || null,
      accountRole: r.account_role || null,
      parentSchoolName: r.parent_school_name || null,
      parentBillingAddress: r.parent_billing_address || null,
      parentPhone: r.parent_phone || null,
      customerBillingAddress: r.customer_billing_address || null,
      customerPhone: r.customer_phone || null,
      departmentName,
      departmentCode,
      branchId,
      branchName,
      branchCode,
      branchAddress,
      branchPhone,
      branchAccountCode: branchCode || departmentCode || (isDept ? r.customer_code : null) || null,
      invoice_date: r.invoice_date,
      date: r.invoice_date,
      due_date: r.due_date,
      dueDate: r.due_date,
      terms: r.terms_label,
      poNumber: r.po_number,
      status: r.status,
      isSalesReceipt: Boolean(r.is_sales_receipt),
      isTaxExempt: Boolean(r.is_tax_exempt),
      currencyCode: r.currency_code,
      exchangeRate: Number(r.exchange_rate),
      foreignTotal: toMoneyNumber(parseDecimal4(r.foreign_total)),
      foreignBalanceDue: toMoneyNumber(parseDecimal4(r.foreign_balance_due)),
      subtotal: r.subtotal,
      subtotalNum: toMoneyNumber(parseDecimal4(r.subtotal)),
      grossSubtotal: r.gross_subtotal,
      grossSubtotalNum: toMoneyNumber(parseDecimal4(r.gross_subtotal)),
      discountType: (r.discount_type as 'amount' | 'percent' | null) ?? null,
      discountValue: r.discount_value !== null && r.discount_value !== undefined ? Number(r.discount_value) : null,
      discountAmount: r.discount_amount,
      discountAmountNum: toMoneyNumber(parseDecimal4(r.discount_amount)),
      otherCharges: r.other_charges,
      otherChargesNum: toMoneyNumber(parseDecimal4(r.other_charges)),
      referralDiscountAmountNum: toMoneyNumber(parseDecimal4(r.referral_discount_amount)),
      referralCodeId: r.referral_code_id !== null ? Number(r.referral_code_id) : null,
      referralAttributionId: r.referral_attribution_id !== null ? Number(r.referral_attribution_id) : null,
      referralEventId: r.referral_event_id !== null ? Number(r.referral_event_id) : null,
      tax_amount: r.tax_amount,
      taxRate: Number(r.tax_rate),
      taxAmountNum: toMoneyNumber(parseDecimal4(r.tax_amount)),
      total: r.total,
      totalNum: toMoneyNumber(parseDecimal4(r.total)),
      total_cost: r.total_cost,
      totalCostNum: toMoneyNumber(parseDecimal4(r.total_cost)),
      gross_profit: r.gross_profit,
      grossProfitNum: toMoneyNumber(parseDecimal4(r.gross_profit)),
      amountPaid: toMoneyNumber(parseDecimal4(r.amount_paid)),
      amountPaidNum: toMoneyNumber(parseDecimal4(r.amount_paid)),
      balance_due: r.balance_due,
      balanceDue: toMoneyNumber(parseDecimal4(r.balance_due)),
      balanceDueNum: toMoneyNumber(parseDecimal4(r.balance_due)),
      depositAppliedAmount: toMoneyNumber(parseDecimal4(r.deposit_applied_amount)),
      writeOffAmount: toMoneyNumber(parseDecimal4(r.write_off_amount)),
      writeOffReason: r.write_off_reason || null,
      writeOffJournalId: r.write_off_journal_id !== null ? Number(r.write_off_journal_id) : null,
      disputedAt: r.disputed_at || null,
      disputeReason: r.dispute_reason || null,
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      depositToAccountId: r.deposit_to_account_id !== null ? Number(r.deposit_to_account_id) : null,
      sourceEstimateId: r.source_estimate_id !== null ? Number(r.source_estimate_id) : null,
      notes: r.notes || '',
      lines: linesByInv.get(Number(r.id)) ?? [],
    };
  });
}

export async function getInvoiceById(tx: Transaction, companyId: number, invoiceId: number) {
  await syncOverdueInvoices(tx, companyId);
  const res = await tx.query<any>(
    `${INVOICE_HEADER_SELECT_SQL} WHERE i.company_id = $1 AND i.id = $2 LIMIT 1`,
    [companyId, invoiceId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
  const hydrated = await hydrateInvoiceRows(tx, companyId, res.rows);
  return stripTransportReserveFields(hydrated[0]);
}

export async function listInvoices(
  tx: Transaction,
  companyId: number,
  options: { customerId?: number; status?: string; isSalesReceipt?: boolean; startDate?: string; endDate?: string; search?: string } = {}
) {
  await syncOverdueInvoices(tx, companyId);
  const conds = ['i.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  if (options.customerId) {
    conds.push(`i.customer_id = $${idx++}`);
    params.push(options.customerId);
  }
  if (options.status) {
    conds.push(`i.status = $${idx++}`);
    params.push(options.status);
  }
  if (options.isSalesReceipt !== undefined) {
    conds.push(`i.is_sales_receipt = $${idx++}`);
    params.push(options.isSalesReceipt);
  }
  if (options.startDate && isoRe.test(options.startDate)) {
    conds.push(`i.invoice_date >= $${idx++}::DATE`);
    params.push(options.startDate);
  }
  if (options.endDate && isoRe.test(options.endDate)) {
    conds.push(`i.invoice_date <= $${idx++}::DATE`);
    params.push(options.endDate);
  }
  if (options.search && options.search.trim()) {
    conds.push(`(i.invoice_number ILIKE $${idx} OR c.company_name ILIKE $${idx} OR COALESCE(i.po_number, '') ILIKE $${idx})`);
    params.push(`%${options.search.trim()}%`);
    idx++;
  }

  const res = await tx.query<any>(
    `${INVOICE_HEADER_SELECT_SQL}
      WHERE ${conds.join(' AND ')}
      ORDER BY i.invoice_date DESC, i.id DESC`,
    params
  );
  return hydrateInvoiceRows(tx, companyId, res.rows);
}

export async function listInvoicesPaginated(
  tx: Transaction,
  companyId: number,
  options: {
    customerId?: number;
    status?: string;
    isSalesReceipt?: boolean;
    startDate?: string;
    endDate?: string;
    pagination?: PaginationParams;
  } = {}
): Promise<{ invoices: any[]; pagination: PaginationMeta }> {
  await syncOverdueInvoices(tx, companyId);
  const conds = ['i.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  if (options.customerId) {
    conds.push(`i.customer_id = $${idx++}`);
    params.push(options.customerId);
  }
  if (options.status) {
    conds.push(`i.status = $${idx++}`);
    params.push(options.status);
  }
  if (options.isSalesReceipt !== undefined) {
    conds.push(`i.is_sales_receipt = $${idx++}`);
    params.push(options.isSalesReceipt);
  }
  if (options.startDate && isoRe.test(options.startDate)) {
    conds.push(`i.invoice_date >= $${idx++}::DATE`);
    params.push(options.startDate);
  }
  if (options.endDate && isoRe.test(options.endDate)) {
    conds.push(`i.invoice_date <= $${idx++}::DATE`);
    params.push(options.endDate);
  }
  const pg = options.pagination;
  if (pg?.search) {
    conds.push(
      `(i.invoice_number ILIKE $${idx} OR c.company_name ILIKE $${idx} OR COALESCE(i.po_number, '') ILIKE $${idx})`
    );
    params.push(`%${pg.search}%`);
    idx++;
  }
  const whereSql = conds.join(' AND ');
  const sortMap: Record<string, string> = {
    invoiceDate: 'i.invoice_date',
    dueDate: 'i.due_date',
    invoiceNumber: 'i.invoice_number',
    total: 'i.total',
    balanceDue: 'i.balance_due',
    status: 'i.status',
    customerName: 'LOWER(c.company_name)',
    id: 'i.id',
  };
  const sortCol = (pg?.sortBy && sortMap[pg.sortBy]) || 'i.invoice_date';
  const sortDir = pg?.sortDir === 'ASC' ? 'ASC' : 'DESC';

  const cntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
      WHERE ${whereSql}`,
    params
  );
  const total = Number(cntRes.rows[0]?.cnt ?? 0);
  const limit = pg?.limit ?? 50;
  const offset = pg?.offset ?? 0;

  const res = await tx.query<any>(
    `${INVOICE_HEADER_SELECT_SQL}
      WHERE ${whereSql}
      ORDER BY ${sortCol} ${sortDir}, i.id DESC
      LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );
  const invoices = await hydrateInvoiceRows(tx, companyId, res.rows);
  return {
    invoices,
    pagination: buildPaginationMeta(total, limit, offset),
  };
}

export async function createInvoiceOrSalesReceipt(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: CreateInvoiceInput
) {
  const isSalesReceipt = Boolean(input.isSalesReceipt);
  const routeKey = isSalesReceipt ? 'sales_receipt_create' : 'invoice_create';
  const idem = await checkRouteIdempotency<{ invoice: any }>(tx, companyId, routeKey, input.idempotencyKey, input);
  if (idem.hit) {
    return { invoice: idem.response.invoice, idempotentReplay: true };
  }

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const customerId = Number(input.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new AccountingError(400, 'Valid customerId is required', 'INVALID_CUSTOMER');
  }

  const custRes = await tx.query<{
    id: number;
    company_name: string;
    terms_label: string;
    credit_limit: string | null;
    balance: string;
    is_tax_exempt: boolean;
    customer_status: string;
    currency_code: string;
  }>(
    `SELECT id, company_name, terms_label, credit_limit::text, balance::text, is_tax_exempt,
            customer_status, currency_code
       FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found in active company', 'CUSTOMER_NOT_FOUND');
  }
  const customer = custRes.rows[0];

  let resolvedBranchId = await resolveCustomerBranchId(tx, companyId, customerId, input.branchId);
  if (resolvedBranchId == null) {
    const noteBranch = extractBranchNameFromNotes(input.notes);
    if (noteBranch) {
      const bRes = await tx.query<{ id: number }>(
        `SELECT id FROM customer_branches WHERE company_id = $1 AND customer_id = $2 AND LOWER(branch_name) = LOWER($3) LIMIT 1`,
        [companyId, customerId, noteBranch]
      );
      if (bRes.rows.length > 0) resolvedBranchId = Number(bRes.rows[0].id);
    }
  }

  // Customer lifecycle check: only active customers may transact (P2/G-05)
  if (customer.customer_status === 'blocked') {
    throw new AccountingError(409, `Customer ${customer.company_name} is blocked and cannot transact`, 'CUSTOMER_BLOCKED');
  }
  if (customer.customer_status === 'inactive') {
    throw new AccountingError(409, `Customer ${customer.company_name} is inactive and cannot transact`, 'CUSTOMER_INACTIVE');
  }

  // Server-side customer contract enforcement (never blocks ordinary cash sales receipts unless policy explicitly requires it)
  if (!isSalesReceipt) {
    const contractCheck = await checkCustomerContractCompliance(tx, companyId, customerId, {
      actionType: 'invoice',
      branchId: resolvedBranchId,
      documentRef: input.invoiceNumber?.trim() || null,
      overrideReason: input.contractOverrideReason || null,
      actor,
      canOverride: hasPermission(actor.role, 'contracts:override_supply'),
    });
    if (!contractCheck.allowed) {
      throw new AccountingError(
        409,
        contractCheck.reason || 'An executed customer Payment Agreement Contract is required before issuing a credit invoice.',
        'CONTRACT_REQUIRED'
      );
    }
  }

  const invoiceDate = input.invoiceDate ? assertIsoDate(input.invoiceDate, 'invoiceDate') : todayIsoDate();
  const defaultTermsDays = isSalesReceipt ? 0 : await getConfiguredPaymentTermsDays(tx, companyId, 30);
  const dueDate = input.dueDate
    ? assertIsoDate(input.dueDate, 'dueDate')
    : isSalesReceipt
    ? invoiceDate
    : addDaysToIso(invoiceDate, defaultTermsDays);
  if (dueDate < invoiceDate) {
    throw new AccountingError(400, 'dueDate must be on or after invoiceDate', 'INVALID_DUE_DATE');
  }

  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new AccountingError(400, 'At least one line item is required', 'EMPTY_LINES');
  }

  const fx = await resolveExchangeRate6(
    tx,
    companyId,
    input.currencyCode || customer.currency_code || ctx.baseCurrency,
    ctx.baseCurrency,
    invoiceDate,
    input.exchangeRate
  );

  const invoiceNumber = input.invoiceNumber?.trim()
    ? input.invoiceNumber.trim()
    : await generateNextDocNumber(
        tx,
        companyId,
        'invoices',
        'invoice_number',
        isSalesReceipt ? 'SR' : 'INV'
      );

  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM invoices WHERE company_id = $1 AND invoice_number = $2 LIMIT 1`,
    [companyId, invoiceNumber]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(409, `Document number ${invoiceNumber} already exists`, 'DUPLICATE_INVOICE_NUMBER');
  }

  const requestedTaxExempt =
    input.isTaxExempt !== undefined ? Boolean(input.isTaxExempt) : Boolean(customer.is_tax_exempt);
  const taxExemption = await resolveCustomerTaxExemption(
    tx,
    companyId,
    customerId,
    invoiceDate,
    requestedTaxExempt
  );
  const isTaxExempt = taxExemption.valid;
  const companyTaxRes = await tx.query<{ sales_tax_rate: string }>(
    `SELECT sales_tax_rate::text AS sales_tax_rate FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const companyTaxRatePct = Number(companyTaxRes.rows[0]?.sales_tax_rate ?? 0);
  // Precedence: explicit invoice tax rate (authoritative per-invoice override) >>
  // configured company default tax rate. Zero is the DB default for an
  // uninitialized company, never an invented tax-free rate. The server recomputes
  // and persists the tax authoritatively; the client is never the source of truth.
  const taxRatePct6 = isTaxExempt
    ? 0n
    : parseDecimal6(
        await resolveTaxRatePct(
          tx,
          companyId,
          input.taxCodeId,
          Number(input.taxRate ?? companyTaxRatePct)
        )
      );

  let depositAccountId: number | null = null;
  let depositAccountType: string | null = null;
  if (isSalesReceipt) {
    const requestedDepositId =
      input.depositToAccountId !== undefined && input.depositToAccountId !== null
        ? input.depositToAccountId
        : ctx.bank1010;
    const resolvedDeposit = await resolveEligibleFinancialAccount(tx, companyId, requestedDepositId, {
      allowUndeposited: true,
      allowCreditCard: false,
      fieldLabel: 'Sales receipt depositToAccountId',
    });
    depositAccountId = resolvedDeposit.id;
    depositAccountType = resolvedDeposit.accountType;
  }

  // First compute foreign line amounts
  let foreignSubtotal4 = 0n;
  let foreignTaxable4 = 0n;
  const preparedLines: Array<{
    itemId: number | null;
    variantId: number | null;
    variantName: string | null;
    description: string;
    quantity6: bigint;
    foreignRate4: bigint;
    foreignAmount4: bigint;
    baseAmount4: bigint;
    explicitUnitCost6: bigint;
    taxable: boolean;
    incomeAccountId: number;
    classId: number | null;
    salesOrderLineId: number | null;
    workOrderId: number | null;
    deliveryNoteId: number | null;
    skipStockOnHandDeductionQty6: bigint;
    listPrice: number | null;
    appliedPriceListId: number | null;
    appliedPricingRuleId: number | null;
    appliedPriceSource: string | null;
    appliedRuleName: string | null;
    appliedDiscountPct: number | null;
    appliedAdjustmentAmount: number | null;
    appliedAdjustmentPct: number | null;
    resolvedUnitCost: number | null;
  }> = [];

  const { settings: invoiceMasterSettings } = await readMasterSettingsBundle(tx, companyId);
  const allowManualOverrides = invoiceMasterSettings.pricingRules?.allowManualPriceOverrides !== false;

  for (let i = 0; i < input.lines.length; i++) {
    const raw = input.lines[i];
    const desc = String(raw.description || '').trim();
    if (!desc) throw new AccountingError(400, `Line ${i + 1}: description is required`);
    const qty6 = parseDecimal6(raw.quantity);
    if (qty6 <= 0n) throw new AccountingError(400, `Line ${i + 1}: quantity must be > 0`);
    let rate4 = parseDecimal4(raw.rate);
    if (rate4 < 0n) throw new AccountingError(400, `Line ${i + 1}: rate cannot be negative`);

    let listPrice: number | null = null;
    let appliedPriceListId: number | null = null;
    let appliedPricingRuleId: number | null = null;
    let appliedPriceSource: string | null = null;
    let appliedRuleName: string | null = null;
    let appliedDiscountPct: number | null = null;
    let appliedAdjustmentAmount: number | null = null;
    let appliedAdjustmentPct: number | null = null;
    let resolvedUnitCost: number | null = null;

    if (raw.itemId) {
      const resolved = await resolveItemPrice(tx, companyId, {
        customerId,
        branchId: resolvedBranchId ?? null,
        itemId: Number(raw.itemId),
        variantId: raw.variantId ? Number(raw.variantId) : null,
        quantity: Number(formatDecimal6(qty6)),
        asOfDate: invoiceDate,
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

      const salesOrderLineIdCheck = raw.salesOrderLineId ? Number(raw.salesOrderLineId) : null;
      const preserveAcceptedQuotePrice = Boolean(input.systemPreserveAcceptedQuotePrices);
      const canManualOverride =
        allowManualOverrides &&
        Boolean(raw.priceOverride) &&
        hasPermission(actor.role, 'companies:settings:write');
      if (!salesOrderLineIdCheck && !preserveAcceptedQuotePrice && !canManualOverride) {
        // Server-authoritative recalculation: prevent unauthorized client price manipulation
        if (resolved.resolvedPrice > 0) {
          rate4 = parseDecimal4(resolved.resolvedPrice);
        }
      } else if (
        resolved.minAllowedPrice !== null &&
        Number(formatDecimal4(rate4)) < resolved.minAllowedPrice - 0.0001
      ) {
        throw new AccountingError(
          409,
          `Line ${i + 1} price is below the configured minimum selling price (${resolved.minAllowedPrice.toFixed(2)}).`,
          'BELOW_MIN_SELLING_PRICE'
        );
      }
    }

    const foreignAmount4 = multiplyQty6ByRate4(qty6, rate4, ctx.roundingMode);
    const baseAmount4 = convertForeign4ToBase4(foreignAmount4, fx.rate6, ctx.roundingMode);
    const taxable = Boolean(raw.taxable) && !isTaxExempt;

    const salesOrderLineId = raw.salesOrderLineId ? Number(raw.salesOrderLineId) : null;
    const workOrderId = raw.workOrderId ? Number(raw.workOrderId) : null;
    const deliveryNoteId = raw.deliveryNoteId ? Number(raw.deliveryNoteId) : null;
    if (salesOrderLineId != null) {
      const solRes = await tx.query<any>(
        `SELECT id, quantity::text, qty_delivered::text, qty_invoiced::text, pre_delivery_invoice_allowed, deposit_percent::text
           FROM sales_order_lines WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, salesOrderLineId]
      );
      if (solRes.rows.length === 0) throw new AccountingError(404, `Sales order line ${salesOrderLineId} not found`, 'SO_LINE_NOT_FOUND');
      const sol = solRes.rows[0];
      const solQty = Number(sol.quantity);
      const solDelivered = Number(sol.qty_delivered);
      const solInvoiced = Number(sol.qty_invoiced);
      const reqQty = Number(formatDecimal6(qty6));
      const depositPercent = Number(sol.deposit_percent || 0);
      const allowedPreDelivery = Boolean(sol.pre_delivery_invoice_allowed) && (Boolean(input.systemAllowPreDelivery) || hasPermission(actor.role, 'invoices:override_delivery_guard'));
      const preDeliveryRequested = solInvoiced + reqQty > solDelivered + 1e-9;
      if (preDeliveryRequested && !allowedPreDelivery) {
        throw new AccountingError(409, `Cannot invoice undelivered quantity for sales order line ${salesOrderLineId}. Delivered ${solDelivered}, invoiced ${solInvoiced}, requested ${reqQty}.`, 'PRE_DELIVERY_INVOICE_BLOCKED');
      }
      if (preDeliveryRequested && allowedPreDelivery && depositPercent > 0) {
        const depositCapQty = solQty * (depositPercent / 100);
        if (solInvoiced + reqQty > depositCapQty + 1e-9) {
          throw new AccountingError(409, `Pre-delivery invoice exceeds deposit cap for sales order line ${salesOrderLineId}. Deposit cap ${depositPercent}% (${depositCapQty.toFixed(6)}), already invoiced ${solInvoiced}, requested ${reqQty}.`, 'DEPOSIT_CAP_EXCEEDED');
        }
      }
      if (solInvoiced + reqQty > solQty + 1e-9) {
        throw new AccountingError(409, `Over-invoicing sales order line ${salesOrderLineId}`, 'OVER_INVOICING');
      }
    }

    foreignSubtotal4 += foreignAmount4;
    if (taxable) foreignTaxable4 += foreignAmount4;

    preparedLines.push({
      itemId: raw.itemId ? Number(raw.itemId) : null,
      variantId: raw.variantId ? Number(raw.variantId) : null,
      variantName: raw.variantName?.trim() || null,
      description: desc,
      quantity6: qty6,
      foreignRate4: rate4,
      foreignAmount4,
      baseAmount4,
      explicitUnitCost6: parseDecimal6(raw.unitCost ?? 0),
      taxable,
      incomeAccountId: raw.incomeAccountId ? Number(raw.incomeAccountId) : ctx.revenue4000,
      classId: raw.classId ? Number(raw.classId) : null,
      salesOrderLineId,
      workOrderId,
      deliveryNoteId,
      skipStockOnHandDeductionQty6:
        typeof raw.skipStockOnHandDeductionQty6 === 'bigint'
          ? raw.skipStockOnHandDeductionQty6
          : parseDecimal6(raw.skipStockOnHandDeductionQty6 ?? 0),
      listPrice,
      appliedPriceListId,
      appliedPricingRuleId,
      appliedPriceSource,
      appliedRuleName,
      appliedDiscountPct,
      appliedAdjustmentAmount,
      appliedAdjustmentPct,
      resolvedUnitCost,
    });
  }

  let effectiveDiscountType = input.discountType ?? null;
  let effectiveDiscountValue = input.discountValue ?? null;
  let effectiveDiscountAmount = input.discountAmount ?? null;
  const applyReferralDiscount = Boolean(input.applyReferralDiscount);
  if (
    applyReferralDiscount &&
    (effectiveDiscountValue === undefined || effectiveDiscountValue === null || String(effectiveDiscountValue).trim() === '') &&
    (effectiveDiscountAmount === undefined || effectiveDiscountAmount === null || String(effectiveDiscountAmount).trim() === '')
  ) {
    const elig = await getCustomerReferralEligibility(tx, companyId, customerId);
    if (elig.featureEnabled && elig.eligible && elig.refereeDiscountPercent > 0) {
      effectiveDiscountType = 'percent';
      effectiveDiscountValue = elig.refereeDiscountPercent;
    }
  }

  const calc = computeDocumentDiscountsAndTotals({
    lines: preparedLines,
    discountType: effectiveDiscountType,
    discountValue: effectiveDiscountValue,
    discountAmount: effectiveDiscountAmount,
    otherCharges: input.otherCharges,
    isTaxExempt,
    taxRatePct6,
    roundingMode: ctx.roundingMode,
  });

  const foreignTax4 = calc.tax4;
  const foreignTotal4 = calc.total4;
  if (foreignTotal4 <= 0n) {
    throw new AccountingError(400, 'Invoice/Receipt total must be greater than zero', 'ZERO_INVOICE');
  }

  const baseGrossSubtotal4 = preparedLines.reduce((s, l) => s + l.baseAmount4, 0n);
  const baseDiscount4 = convertForeign4ToBase4(calc.discount4, fx.rate6, ctx.roundingMode);
  const baseOtherCharges4 = convertForeign4ToBase4(calc.otherCharges4, fx.rate6, ctx.roundingMode);
  const baseSubtotal4 = baseGrossSubtotal4 - baseDiscount4 + baseOtherCharges4;
  const baseTax4 = convertForeign4ToBase4(foreignTax4, fx.rate6, ctx.roundingMode);
  const baseTotal4 = baseSubtotal4 + baseTax4;

  // Enforce global document discount & below-cost policy on invoices/sales receipts
  if (baseDiscount4 > 0n) {
    const estCost4 = preparedLines.reduce((sum, l) => {
      if (l.explicitUnitCost6 > 0n) {
        return sum + divRoundBigInt(l.quantity6 * l.explicitUnitCost6, 100000000n, ctx.roundingMode);
      }
      if (l.resolvedUnitCost !== null && l.resolvedUnitCost > 0) {
        return sum + multiplyQty6ByRate4(l.quantity6, parseDecimal4(l.resolvedUnitCost), ctx.roundingMode);
      }
      return sum;
    }, 0n);
    const hasExplicitManualDisc =
      (input.discountValue !== undefined && input.discountValue !== null && String(input.discountValue).trim() !== '') ||
      (input.discountAmount !== undefined && input.discountAmount !== null && String(input.discountAmount).trim() !== '');
    await enforceDocumentPricingPolicy(tx, companyId, {
      channel: 'invoice',
      grossSubtotal4: baseGrossSubtotal4,
      discount4: baseDiscount4,
      totalEstimatedCost4: estCost4,
      isManualDiscount: hasExplicitManualDisc,
    });
  }

  // Enforce Customer Credit Limit for open AR invoices (D-9). An approved
  // override requires customers:change_credit_limit plus a written reason.
  if (!isSalesReceipt && customer.credit_limit !== null) {
    const limit4 = parseDecimal4(customer.credit_limit);
    const exposure = await getCustomerCreditExposure(tx, companyId, customerId);
    const nextAr4 = exposure.exposure4 + baseTotal4;
    if (nextAr4 > limit4) {
      const overrideReason = String(input.creditOverrideReason || '').trim();
      const canOverride =
        overrideReason.length > 0 && hasPermission(actor.role, 'customers:change_credit_limit');
      if (!canOverride) {
        throw new AccountingError(
          409,
          `Invoice exceeds ${customer.company_name}'s credit limit (${formatDecimal2(limit4)}).`,
          'CREDIT_LIMIT_EXCEEDED'
        );
      }
      await writeAuditLog(tx, {
        companyId,
        actorUserId: actor.userId,
        actorUsername: actor.username,
        action: 'CREDIT_LIMIT_OVERRIDE',
        tableName: 'customers',
        recordId: customerId,
        oldValues: { exposure: formatDecimal4(exposure.exposure4), creditLimit: formatDecimal4(limit4) },
        newValues: {
          invoiceTotal: formatDecimal4(baseTotal4),
          projectedExposure: formatDecimal4(nextAr4),
          reason: overrideReason,
        },
      });
    }
  }

  const amountPaid4 = isSalesReceipt ? baseTotal4 : 0n;
  const balanceDue4 = isSalesReceipt ? 0n : baseTotal4;
  const foreignBalanceDue4 = isSalesReceipt ? 0n : foreignTotal4;
  const todayIso = todayIsoDate();
  const initialStatus = isSalesReceipt ? 'paid' : dueDate < todayIso ? 'overdue' : 'sent';

  // Insert invoice header first so movements can reference invoice.id
  const hdrIns = await tx.query<{ id: number }>(
    `INSERT INTO invoices (
       company_id, invoice_number, customer_id, branch_id, invoice_date, due_date, terms_label, po_number,
       status, is_sales_receipt, is_tax_exempt,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       subtotal, tax_rate, tax_amount, total, total_cost,
       amount_paid, balance_due, source_estimate_id, notes,
       currency_code, exchange_rate, foreign_total, foreign_balance_due, deposit_to_account_id, tax_code_id
     ) VALUES (
       $1, $2, $3, $4, $5::DATE, $6::DATE, $7, $8,
       $9, $10, $11,
       $12::NUMERIC(19,4), $13, $14::NUMERIC(19,4), $15::NUMERIC(19,4), $16::NUMERIC(19,4),
       $17::NUMERIC(19,4), $18::NUMERIC(9,6), $19::NUMERIC(19,4), $20::NUMERIC(19,4), 0.0000,
       $21::NUMERIC(19,4), $22::NUMERIC(19,4), $23, $24,
       $25, $26::NUMERIC(19,6), $27::NUMERIC(19,4), $28::NUMERIC(19,4), $29, $30
     ) RETURNING id`,
    [
      companyId,
      invoiceNumber,
      customerId,
      resolvedBranchId,
      invoiceDate,
      dueDate,
      input.terms?.trim() || customer.terms_label || 'Net 30',
      input.poNumber?.trim() || null,
      initialStatus,
      isSalesReceipt,
      isTaxExempt,
      formatDecimal4(baseGrossSubtotal4),
      calc.discountType,
      calc.discountValue4 !== null ? formatDecimal4(calc.discountValue4) : null,
      formatDecimal4(baseDiscount4),
      formatDecimal4(baseOtherCharges4),
      formatDecimal4(baseSubtotal4),
      formatDecimal6(taxRatePct6),
      formatDecimal4(baseTax4),
      formatDecimal4(baseTotal4),
      formatDecimal4(amountPaid4),
      formatDecimal4(balanceDue4),
      input.sourceEstimateId ? Number(input.sourceEstimateId) : null,
      input.notes?.trim() || null,
      fx.currencyCode,
      fx.rateStr,
      formatDecimal4(foreignTotal4),
      formatDecimal4(foreignBalanceDue4),
      depositAccountId,
      input.taxCodeId ? Number(input.taxCodeId) : null,
    ]
  );
  const invoiceId = Number(hdrIns.rows[0].id);

  // Process lines, inventory deductions & build GL lines
  const revenueByAcct = new Map<number, bigint>();
  const cogsByAcct = new Map<number, bigint>();
  const invCreditByAcct = new Map<number, bigint>();
  let totalCost4 = 0n;

  for (let i = 0; i < preparedLines.length; i++) {
    const l = preparedLines[i];
    let incomeAcctId = l.incomeAccountId;
    let unitCost6 = l.explicitUnitCost6;
    let lineTotalCost4 = divRoundBigInt(l.quantity6 * unitCost6, 100000000n, ctx.roundingMode);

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
          explicitUnitCost6: l.explicitUnitCost6,
          skipStockOnHandDeductionQty6: l.skipStockOnHandDeductionQty6,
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
    revenueByAcct.set(incomeAcctId, (revenueByAcct.get(incomeAcctId) ?? 0n) + l.baseAmount4);

    const baseRate4 = convertForeign4ToBase4(l.foreignRate4, fx.rate6, ctx.roundingMode);
    const unitCostAtSale4 =
      unitCost6 > 0n
        ? divRoundBigInt(unitCost6, 100n, ctx.roundingMode)
        : l.resolvedUnitCost !== null
        ? parseDecimal4(l.resolvedUnitCost)
        : null;
    const grossProfitAtSale4 =
      lineTotalCost4 > 0n
        ? l.baseAmount4 - lineTotalCost4
        : unitCostAtSale4 !== null && unitCostAtSale4 > 0n
        ? l.baseAmount4 - multiplyQty6ByRate4(l.quantity6, unitCostAtSale4, ctx.roundingMode)
        : null;
    const grossMarginAtSale =
      grossProfitAtSale4 !== null && l.baseAmount4 > 0n
        ? computeProfitMetrics4(l.baseAmount4, l.baseAmount4 - grossProfitAtSale4).grossMarginPct
        : null;
    await tx.query(
      `INSERT INTO invoice_lines (
         company_id, invoice_id, line_order, item_id, variant_id, variant_name, description,
         quantity, rate, amount, unit_cost, total_cost, taxable, class_id,
         sales_order_line_id, work_order_id, delivery_note_id,
         list_price, applied_price_list_id, applied_pricing_rule_id,
         applied_price_source, applied_rule_name, applied_discount_pct,
         applied_adjustment_amount, applied_adjustment_pct,
         unit_cost_at_sale, gross_profit_at_sale, gross_margin_at_sale
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8::NUMERIC(19,6), $9::NUMERIC(19,4), $10::NUMERIC(19,4), $11::NUMERIC(19,6), $12::NUMERIC(19,4), $13, $14,
         $15, $16, $17,
         $18::NUMERIC(19,4), $19, $20, $21, $22, $23::NUMERIC(9,4),
         $24::NUMERIC(19,4), $25::NUMERIC(9,4),
         $26::NUMERIC(19,4), $27::NUMERIC(19,4), $28::NUMERIC(9,4)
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
        formatDecimal4(baseRate4),
        formatDecimal4(l.baseAmount4),
        formatDecimal6(unitCost6),
        formatDecimal4(lineTotalCost4),
        l.taxable,
        l.classId,
        l.salesOrderLineId,
        l.workOrderId,
        l.deliveryNoteId,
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
    if (l.salesOrderLineId != null) {
      await tx.query(
        `UPDATE sales_order_lines
            SET qty_invoiced = qty_invoiced + $3::NUMERIC(19,6), updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, l.salesOrderLineId, formatDecimal6(l.quantity6)]
      );
    }
  }

  await tx.query(
    `UPDATE invoices SET total_cost = $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId, formatDecimal4(totalCost4)]
  );

  // Build Double-Entry Journal through Accounting Engine
  const jeLines: JournalLineInput[] = [
    {
      accountId: isSalesReceipt ? depositAccountId! : ctx.ar1100,
      debit: formatDecimal4(baseTotal4),
      credit: '0.0000',
      description: `${isSalesReceipt ? 'Sales Receipt' : 'Accounts Receivable'} — ${invoiceNumber}`,
      partyType: 'customer',
      partyId: customerId,
    },
  ];

  if (baseDiscount4 > 0n) {
    const smartAccts = await resolveSmartOpsAccounts(tx, companyId, actor);
    jeLines.push({
      accountId: smartAccts.salesDiscounts4100,
      debit: formatDecimal4(baseDiscount4),
      credit: '0.0000',
      description:
        calc.discountType === 'percent' && calc.discountValue4 !== null
          ? `Sales Discount (${Number(formatDecimal4(calc.discountValue4))}%) — ${invoiceNumber}`
          : `Sales Discount — ${invoiceNumber}`,
      partyType: 'customer',
      partyId: customerId,
    });
  }

  for (const [acctId, amt4] of revenueByAcct.entries()) {
    if (amt4 > 0n) {
      jeLines.push({
        accountId: acctId,
        debit: '0.0000',
        credit: formatDecimal4(amt4),
        description: `Sales Revenue — ${invoiceNumber}`,
        partyType: 'customer',
        partyId: customerId,
      });
    }
  }

  if (baseOtherCharges4 > 0n) {
    jeLines.push({
      accountId: ctx.revenue4000,
      debit: '0.0000',
      credit: formatDecimal4(baseOtherCharges4),
      description: `Additional Charges — ${invoiceNumber}`,
      partyType: 'customer',
      partyId: customerId,
    });
  }

  if (baseTax4 > 0n) {
    jeLines.push({
      accountId: ctx.salesTax2200,
      debit: '0.0000',
      credit: formatDecimal4(baseTax4),
      description: `Sales Tax Payable — ${invoiceNumber}`,
    });
  }

  for (const [cogsAcct, amt4] of cogsByAcct.entries()) {
    if (amt4 > 0n) {
      jeLines.push({
        accountId: cogsAcct,
        debit: formatDecimal4(amt4),
        credit: '0.0000',
        description: `COGS — ${invoiceNumber}`,
      });
    }
  }
  for (const [invAcct, amt4] of invCreditByAcct.entries()) {
    if (amt4 > 0n) {
      jeLines.push({
        accountId: invAcct,
        debit: '0.0000',
        credit: formatDecimal4(amt4),
        description: `Inventory Issued — ${invoiceNumber}`,
      });
    }
  }

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate: invoiceDate,
    description: `${isSalesReceipt ? 'Sales Receipt' : 'Invoice'} ${invoiceNumber} — ${customer.company_name}`,
    reference: invoiceNumber,
    sourceType: isSalesReceipt ? 'sales_receipt' : 'invoice',
    sourceId: invoiceId,
    idempotencyKey: `${routeKey}-je-${companyId}-${invoiceNumber}`,
    lines: jeLines,
  });

  await tx.query(
    `UPDATE invoices SET journal_txn_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId, postedJe.transaction.id]
  );

  // If Sales Receipt deposited directly into a Bank account, also post to Bank Register immediately.
  // When deposited into OtherCurrentAsset (e.g. 1050 Undeposited Funds), it enters Bank Register upon batched recordDeposit.
  if (isSalesReceipt && depositAccountId && depositAccountType === 'Bank') {
    const baRes = await tx.query<{ id: number }>(
      `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
      [companyId, depositAccountId]
    );
    const btIns = await tx.query<{ id: number }>(
      `INSERT INTO bank_transactions (
         company_id, account_id, bank_account_id, txn_date, payee, txn_type,
         ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, customer_id, category
       ) VALUES (
         $1, $2, $3, $4::DATE, $5, 'Sales Receipt',
         $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9, $10, $11, 'Printing & Sales Revenue'
       ) RETURNING id`,
      [
        companyId,
        depositAccountId,
        baRes.rows[0] ? Number(baRes.rows[0].id) : null,
        invoiceDate,
        customer.company_name,
        invoiceNumber,
        input.notes?.trim() || `Point-of-sale receipt ${invoiceNumber}`,
        formatDecimal4(baseTotal4),
        ctx.revenue4000,
        postedJe.transaction.id,
        customerId,
      ]
    );
    await tx.query(
      `UPDATE invoices SET deposited_bank_txn_id = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, invoiceId, Number(btIns.rows[0].id)]
    );
  }

  if (input.sourceEstimateId) {
    await tx.query(
      `UPDATE estimates SET status = 'invoiced', decided_at = COALESCE(decided_at, NOW())
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(input.sourceEstimateId)]
    );
  }

  await recalculateCustomerBalance(tx, companyId, customerId);

  if (applyReferralDiscount) {
    await applyReferralTrackingOnInvoice(tx, companyId, actor, {
      invoiceId,
      invoiceNumber,
      invoiceDate,
      customerId,
      grossSubtotal4: baseGrossSubtotal4,
      refereeDiscount4: baseDiscount4,
      netSales4: baseSubtotal4,
      isSalesReceipt,
    });
  }

  await recordSalesInvoiceContribution(tx, companyId, actor, {
    invoiceId,
    invoiceNumber,
    invoiceDate,
    subtotalExclTax: baseSubtotal4,
    customerName: customer.company_name,
    sourceType: isSalesReceipt ? 'sales_receipt' : 'invoice',
    sourceLabel: isSalesReceipt ? 'Sales Receipt' : 'Sales Invoice',
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: isSalesReceipt ? 'SALES_RECEIPT_POSTED' : 'INVOICE_POSTED',
    tableName: 'invoices',
    recordId: invoiceId,
    newValues: {
      invoiceNumber,
      customerId,
      grossSubtotal: formatDecimal4(baseGrossSubtotal4),
      discountAmount: formatDecimal4(baseDiscount4),
      otherCharges: formatDecimal4(baseOtherCharges4),
      total: formatDecimal4(baseTotal4),
      currencyCode: fx.currencyCode,
      journalTxnId: postedJe.transaction.id,
    },
  });

  const created = await getInvoiceById(tx, companyId, invoiceId);
  await saveRouteIdempotency(
    tx,
    companyId,
    routeKey,
    input.idempotencyKey,
    idem.payloadHash,
    201,
    { invoice: created },
    actor.userId
  );

  return { invoice: created, idempotentReplay: false };
}

export async function voidInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  invoiceId: number,
  reason?: string
) {
  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    customer_id: number;
    status: string;
    is_sales_receipt: boolean;
    amount_paid: string;
    journal_txn_id: number | null;
  }>(
    `SELECT id, invoice_number, customer_id, status, is_sales_receipt, amount_paid::text, journal_txn_id
       FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, invoiceId]
  );
  if (invRes.rows.length === 0) throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
  const inv = invRes.rows[0];
  if (inv.status === 'voided') {
    throw new AccountingError(409, `Invoice ${inv.invoice_number} is already voided`, 'ALREADY_VOIDED');
  }
  const invTotal4Res = await tx.query<{ total: string; foreign_total: string }>(
    `SELECT total::text, foreign_total::text FROM invoices WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId]
  );
  const invTotal4 = parseDecimal4(invTotal4Res.rows[0]?.total ?? '0');
  const invForeignTotal4 = parseDecimal4(invTotal4Res.rows[0]?.foreign_total ?? '0');

  let activeAdvAlloc4 = 0n;
  let activePmtAlloc4 = 0n;
  if (!inv.is_sales_receipt && parseDecimal4(inv.amount_paid) > 0n) {
    const advSumRes = await tx.query<{ s: string }>(
      `SELECT COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE -amount END), 0)::NUMERIC(19,4)::text AS s
         FROM customer_advance_allocations
        WHERE company_id = $1 AND invoice_id = $2`,
      [companyId, invoiceId]
    );
    const pmtSumRes = await tx.query<{ s: string }>(
      `SELECT COALESCE(SUM(pa.amount), 0)::NUMERIC(19,4)::text AS s
         FROM payment_allocations pa
         JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
        WHERE pa.company_id = $1 AND pa.invoice_id = $2
          AND pa.reversed_at IS NULL AND p.is_voided = FALSE`,
      [companyId, invoiceId]
    );
    activeAdvAlloc4 = parseDecimal4(advSumRes.rows[0]?.s ?? '0');
    activePmtAlloc4 = parseDecimal4(pmtSumRes.rows[0]?.s ?? '0');
    const explained4 = activeAdvAlloc4 + activePmtAlloc4;
    if (explained4 !== parseDecimal4(inv.amount_paid)) {
      throw new AccountingError(
        409,
        `Cannot void invoice ${inv.invoice_number} with applied payments or credits. Void the payment or credit application first.`,
        'HAS_APPLIED_PAYMENTS'
      );
    }
  }

  // F2 fix: Block voiding of legacy/unlinked invoices whose GL entry is missing
  if (inv.status !== 'draft' && !inv.journal_txn_id) {
    throw new AccountingError(
      409,
      `Invoice ${inv.invoice_number} has no linked journal entry (journal_txn_id is NULL); record an offsetting credit memo instead of voiding.`,
      'MISSING_JOURNAL_TXN'
    );
  }

  // Prevent voiding an invoice after returns/restocks have already been processed against it.
  const retChk = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM customer_return_dispositions
      WHERE company_id = $1
        AND original_source_type IN ('invoice', 'sales_receipt', 'pos_sale')
        AND original_source_id = $2`,
    [companyId, invoiceId]
  );
  if (Number(retChk.rows[0]?.cnt ?? '0') > 0) {
    throw new AccountingError(
      409,
      `Cannot void ${inv.invoice_number} because customer returns have already been recorded against it.`,
      'INVOICE_HAS_RETURNS'
    );
  }

  // Block voiding when linked goods have already been delivered unless already returned/credited.
  const linkedSolDeliveryChk = await tx.query<{
    sales_order_line_id: number;
    qty_delivered: string;
    dn_status: string | null;
  }>(
    `SELECT il.sales_order_line_id, sol.qty_delivered::text, dn.status AS dn_status
       FROM invoice_lines il
       JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
       LEFT JOIN delivery_notes dn ON dn.company_id = il.company_id AND dn.id = il.delivery_note_id
      WHERE il.company_id = $1 AND il.invoice_id = $2 AND il.sales_order_line_id IS NOT NULL`,
    [companyId, invoiceId]
  );
  const linkedDeliveredDnChk = await tx.query<{ id: number; delivery_number: string }>(
    `SELECT id, delivery_number
       FROM delivery_notes
      WHERE company_id = $1 AND invoice_id = $2 AND status = 'delivered'
      LIMIT 1`,
    [companyId, invoiceId]
  );
  const hasDeliveredGoods =
    linkedDeliveredDnChk.rows.length > 0 ||
    linkedSolDeliveryChk.rows.some(
      r => parseDecimal6(r.qty_delivered) > 0n || r.dn_status === 'delivered'
    );
  if (hasDeliveredGoods) {
    throw new AccountingError(
      409,
      `Cannot void ${inv.invoice_number} because goods have already been delivered. Reverse/return the delivery or issue a Credit Memo with customer returns instead.`,
      'INVOICE_HAS_DELIVERIES'
    );
  }

  let reversedAdvanceAllocations: Array<{ allocationId: number; reversalId: number; advanceId: number; amount4: string; journalTxnId: number }> = [];
  let unappliedPaymentCount = 0;
  if (!inv.is_sales_receipt && activeAdvAlloc4 > 0n) {
    reversedAdvanceAllocations = await reverseAdvanceAllocationsForInvoiceVoid(
      tx,
      companyId,
      actor,
      invoiceId,
      reason || `Void Invoice ${inv.invoice_number}`
    );
  }
  if (!inv.is_sales_receipt && activePmtAlloc4 > 0n) {
    // Preserve original payment receipt and allocation history while restoring
    // the separate invoice payment back to unapplied customer payment liability.
    const unappRes = await tx.query<{ payment_id: number; amount: string }>(
      `UPDATE payment_allocations pa
          SET reversed_at = NOW(),
              reversed_by_user_id = $3,
              reversal_reason = $4
         FROM payments p
        WHERE pa.company_id = $1
          AND pa.invoice_id = $2
          AND pa.reversed_at IS NULL
          AND p.company_id = pa.company_id
          AND p.id = pa.payment_id
          AND p.is_voided = FALSE
        RETURNING pa.payment_id, pa.amount::text`,
      [companyId, invoiceId, actor.userId, reason || `Invoice ${inv.invoice_number} cancelled`]
    );
    unappliedPaymentCount = unappRes.rows.length;
    for (const u of unappRes.rows) {
      await writeAuditLog(tx, {
        companyId,
        actorUserId: actor.userId,
        actorUsername: actor.username,
        action: 'PAYMENT_ALLOCATION_RESTORED_UNAPPLIED',
        tableName: 'payment_allocations',
        recordId: Number(u.payment_id),
        newValues: {
          invoiceId,
          invoiceNumber: inv.invoice_number,
          paymentId: Number(u.payment_id),
          amount: u.amount,
          reason: reason || `Invoice ${inv.invoice_number} cancelled`,
        },
      });
    }
    await tx.query(
      `UPDATE invoices
          SET amount_paid = 0.0000,
              balance_due = $3::NUMERIC(19,4),
              foreign_balance_due = $4::NUMERIC(19,4)
        WHERE company_id = $1 AND id = $2`,
      [companyId, invoiceId, formatDecimal4(invTotal4), formatDecimal4(invForeignTotal4)]
    );
  } else if (!inv.is_sales_receipt && activeAdvAlloc4 > 0n) {
    await tx.query(
      `UPDATE invoices
          SET foreign_balance_due = $3::NUMERIC(19,4)
        WHERE company_id = $1 AND id = $2`,
      [companyId, invoiceId, formatDecimal4(invForeignTotal4)]
    );
  }

  let reversalJournalId: number | null = null;
  if (inv.journal_txn_id) {
    const rev = await reverseJournalEntry(tx, companyId, actor, Number(inv.journal_txn_id), {
      reason: reason || `Void ${inv.is_sales_receipt ? 'Sales Receipt' : 'Invoice'} ${inv.invoice_number}`,
      idempotencyKey: `void-invoice-${inv.journal_txn_id}`,
    });
    reversalJournalId = rev.reversal.id;
  }

  // Void linked bank transaction for Sales Receipts
  if (inv.is_sales_receipt && inv.journal_txn_id) {
    await tx.query(
      `UPDATE bank_transactions SET status = 'voided' WHERE company_id = $1 AND journal_txn_id = $2`,
      [companyId, inv.journal_txn_id]
    );
  }

  // Detach any non-delivered delivery notes pointing to this voided invoice
  await tx.query(
    `UPDATE delivery_notes SET invoice_id = NULL
      WHERE company_id = $1 AND invoice_id = $2 AND status <> 'delivered'`,
    [companyId, invoiceId]
  );

  // Decrement qty_invoiced and restore consumed stock reservations on linked active SO lines
  const invSoLinesRes = await tx.query<{
    sales_order_line_id: number;
    invoiced_qty: string;
    fulfillment_type: string;
    so_status: string;
    sol_status: string;
  }>(
    `SELECT il.sales_order_line_id, SUM(il.quantity)::text AS invoiced_qty,
            sol.fulfillment_type, so.status AS so_status, sol.status AS sol_status
       FROM invoice_lines il
       JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
       JOIN sales_orders so ON so.company_id = sol.company_id AND so.id = sol.sales_order_id
      WHERE il.company_id = $1 AND il.invoice_id = $2 AND il.sales_order_line_id IS NOT NULL
      GROUP BY il.sales_order_line_id, sol.fulfillment_type, so.status, sol.status`,
    [companyId, invoiceId]
  );
  for (const solRow of invSoLinesRes.rows) {
    const solId = Number(solRow.sales_order_line_id);
    const invQty6 = parseDecimal6(solRow.invoiced_qty);
    await tx.query(
      `UPDATE sales_order_lines
          SET qty_invoiced = GREATEST(0, qty_invoiced - $3::NUMERIC(19,6)),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, solId, formatDecimal6(invQty6)]
    );
    if (
      solRow.fulfillment_type === 'stock' &&
      solRow.so_status !== 'cancelled' &&
      solRow.sol_status !== 'cancelled' &&
      invQty6 > 0n
    ) {
      let remRestoreRes6 = invQty6;
      const resRows = await tx.query<any>(
        `SELECT id, item_id, variant_id, quantity_reserved, quantity_released, quantity_consumed
           FROM stock_reservations
          WHERE company_id = $1 AND sales_order_line_id = $2
            AND status IN ('consumed', 'partially_consumed')
            AND quantity_consumed > 0
          ORDER BY id DESC
          FOR UPDATE`,
        [companyId, solId]
      );
      for (const r of resRows.rows) {
        if (remRestoreRes6 <= 0n) break;
        const consumed6 = parseDecimal6(r.quantity_consumed);
        if (consumed6 <= 0n) continue;
        const take6 = remRestoreRes6 >= consumed6 ? consumed6 : remRestoreRes6;
        const nextConsumed6 = consumed6 - take6;
        const nextStatus = nextConsumed6 > 0n ? 'partially_consumed' : 'active';
        await tx.query(
          `UPDATE stock_reservations
              SET quantity_consumed = $3::NUMERIC(19,6),
                  status = $4,
                  consumed_at = CASE WHEN $4 = 'active' THEN NULL ELSE consumed_at END,
                  updated_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(r.id), formatDecimal6(nextConsumed6), nextStatus]
        );
        await tx.query(
          `UPDATE inventory_items
              SET reserved_qty = COALESCE(reserved_qty, 0) + $3::NUMERIC(19,6)
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(r.item_id), formatDecimal6(take6)]
        );
        if (r.variant_id != null) {
          await tx.query(
            `UPDATE item_variants
                SET reserved_qty = COALESCE(reserved_qty, 0) + $4::NUMERIC(19,6)
              WHERE company_id = $1 AND item_id = $2 AND id = $3`,
            [companyId, Number(r.item_id), Number(r.variant_id), formatDecimal6(take6)]
          );
        }
        remRestoreRes6 -= take6;
      }
    }
  }

  // Restore the costed FIFO layers consumed by this sale, then the quantities & location stock_balances.
  for (const st of ['invoice', 'sales_receipt'] as const) {
    await reverseLotAllocationsForSource(tx, companyId, actor, {
      sourceType: st,
      sourceId: invoiceId,
      reason: reason || 'Invoice void',
    });
  }

  // Restore inventory movements created by this invoice/sales receipt
  const movs = await tx.query<{
    id: number;
    item_id: number;
    variant_id: number | null;
    quantity_delta: string;
    unit_cost: string;
    location: string | null;
    location_allocations: any;
  }>(
    `SELECT id, item_id, variant_id, quantity_delta::text, unit_cost::text, location, location_allocations
       FROM inventory_movements
      WHERE company_id = $1
        AND source_type IN ('invoice', 'sales_receipt')
        AND source_id = $2
        AND reverses_movement_id IS NULL`,
    [companyId, invoiceId]
  );
  for (const m of movs.rows) {
    const restoreQty6 = -parseDecimal6(m.quantity_delta);
    const itRes = await tx.query<{ on_hand: string; item_type: string; is_stock_managed: boolean; location: string | null }>(
      `SELECT on_hand::text, item_type, COALESCE(is_stock_managed, FALSE) AS is_stock_managed, location
         FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, Number(m.item_id)]
    );
    if (itRes.rows.length > 0 && isStockManagedCategory(itRes.rows[0].item_type, itRes.rows[0].is_stock_managed)) {
      const itemRow = itRes.rows[0];
      const itemIdNum = Number(m.item_id);
      const variantIdNum = m.variant_id ? Number(m.variant_id) : null;
      const nextBal6 = parseDecimal6(itemRow.on_hand) + restoreQty6;
      await tx.query(
        `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
        [companyId, itemIdNum, formatDecimal6(nextBal6)]
      );
      if (variantIdNum) {
        const vRes = await tx.query<{ on_hand: string }>(
          `SELECT on_hand::text FROM item_variants WHERE company_id = $1 AND id = $2 FOR UPDATE`,
          [companyId, variantIdNum]
        );
        if (vRes.rows.length > 0) {
          const nextVBal6 = parseDecimal6(vRes.rows[0].on_hand) + restoreQty6;
          await tx.query(
            `UPDATE item_variants SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
            [companyId, variantIdNum, formatDecimal6(nextVBal6)]
          );
        }
      }

      // Restore location stock_balances proportionally/exactly from recorded location_allocations
      const rawAllocs = Array.isArray(m.location_allocations)
        ? m.location_allocations
        : typeof m.location_allocations === 'string'
        ? JSON.parse(m.location_allocations || '[]')
        : [];
      const fallbackLoc = m.location || itemRow.location || 'Main';
      const restoreAllocs: Array<{ location: string; qty: string }> =
        Array.isArray(rawAllocs) && rawAllocs.length > 0
          ? rawAllocs
          : [{ location: fallbackLoc, qty: formatDecimal6(restoreQty6) }];

      const existingBalRes = await tx.query<{ id: number }>(
        `SELECT id FROM stock_balances
          WHERE company_id = $1 AND item_id = $2 AND COALESCE(variant_id, 0) = COALESCE($3, 0)
          LIMIT 1`,
        [companyId, itemIdNum, variantIdNum]
      );
      if (existingBalRes.rows.length === 0) {
        await tx.query(
          `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty)
           VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6))`,
          [companyId, itemIdNum, variantIdNum, restoreAllocs[0]?.location || fallbackLoc, formatDecimal6(nextBal6)]
        );
      } else {
        for (const alloc of restoreAllocs) {
          const allocQty6 = parseDecimal6(alloc.qty);
          if (allocQty6 <= 0n) continue;
          const loc = String(alloc.location || fallbackLoc).trim() || 'Main';
          const locUpd = await tx.query<{ id: number }>(
            `UPDATE stock_balances
                SET qty = qty + $4::NUMERIC(19,6), updated_at = NOW()
              WHERE company_id = $1 AND item_id = $2
                AND COALESCE(variant_id, 0) = COALESCE($3, 0)
                AND LOWER(location) = LOWER($5)
              RETURNING id`,
            [companyId, itemIdNum, variantIdNum, formatDecimal6(allocQty6), loc]
          );
          if (locUpd.rows.length === 0) {
            await tx.query(
              `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty)
               VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6))`,
              [companyId, itemIdNum, variantIdNum, loc, formatDecimal6(allocQty6)]
            );
          }
        }
      }

      await tx.query(
        `INSERT INTO inventory_movements (
           company_id, item_id, variant_id, movement_type, quantity_delta, unit_cost,
           balance_qty, balance_avg_cost, source_type, source_id, reverses_movement_id, location, location_allocations
         ) VALUES ($1, $2, $3, 'void', $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,6), $5::NUMERIC(19,6), $7, $8, $9, $10, $11::JSONB)`,
        [
          companyId,
          itemIdNum,
          variantIdNum,
          formatDecimal6(restoreQty6),
          m.unit_cost,
          formatDecimal6(nextBal6),
          inv.is_sales_receipt ? 'sales_receipt' : 'invoice',
          invoiceId,
          Number(m.id),
          fallbackLoc,
          JSON.stringify(restoreAllocs),
        ]
      );
    }
  }

  await tx.query(
    `UPDATE invoices SET status = 'voided' WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId]
  );
  await reverseSalesInvoiceContribution(tx, companyId, actor, {
    invoiceId,
    invoiceNumber: inv.invoice_number,
    reason,
  });
  await voidPendingInvoiceReferral(tx, companyId, invoiceId, reason);
  await recalculateCustomerBalance(tx, companyId, Number(inv.customer_id));

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVOICE_VOIDED',
    tableName: 'invoices',
    recordId: invoiceId,
    oldValues: { status: inv.status },
    newValues: {
      status: 'voided',
      reason: reason || null,
      reversalJournalId,
      reversedAdvanceAllocationCount: reversedAdvanceAllocations.length,
      unappliedPaymentCount,
    },
  });

  const updated = await getInvoiceById(tx, companyId, invoiceId);
  return { invoice: updated, reversalJournalId, reversedAdvanceAllocations, unappliedPaymentCount };
}

// ============================================================================
// CUSTOMER PAYMENTS (Multi-Invoice Allocations, Overpayments, FX Gain/Loss)
// ============================================================================

export async function listPayments(tx: Transaction, companyId: number, customerId?: number) {
  const res = await tx.query<any>(
    `SELECT p.id, p.payment_number, p.customer_id, p.branch_id,
            p.target_branch_id, p.cross_branch_confirmed,
            p.allocation_confirmed_by_user_id, p.allocation_confirmed_at::text,
            acu.username AS allocation_confirmed_by_username,
            c.company_name AS customer_name, c.customer_code, c.account_role, c.department_code,
            pc.company_name AS parent_school_name,
            cb.branch_name, cb.branch_code,
            tcb.branch_name AS target_branch_name, tcb.branch_code AS target_branch_code,
            p.payment_date::text, p.amount::text, p.payment_method, p.reference_number,
            p.deposit_to_account_id, a.name AS deposit_account_name,
            p.discount_override, p.discount_override_note, p.is_voided,
            p.journal_txn_id, p.memo, p.currency_code, p.exchange_rate::text, p.foreign_amount::text
       FROM payments p
       JOIN customers c ON c.company_id = p.company_id AND c.id = p.customer_id
       LEFT JOIN customers pc ON pc.company_id = c.company_id AND pc.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customer_branches cb ON cb.company_id = p.company_id AND cb.id = p.branch_id
       LEFT JOIN customer_branches tcb ON tcb.company_id = p.company_id AND tcb.id = p.target_branch_id
       LEFT JOIN users acu ON acu.id = p.allocation_confirmed_by_user_id
       JOIN accounts a ON a.company_id = p.company_id AND a.id = p.deposit_to_account_id
      WHERE p.company_id = $1 ${customerId ? 'AND p.customer_id = $2' : ''}
      ORDER BY p.payment_date DESC, p.id DESC`,
    customerId ? [companyId, customerId] : [companyId]
  );

  if (res.rows.length === 0) return [];
  const pmtIds = res.rows.map(r => Number(r.id));
  const allocRes = await tx.query<any>(
    `SELECT pa.payment_id, pa.invoice_id, i.invoice_number, i.branch_id AS invoice_branch_id,
            icb.branch_name AS invoice_branch_name, icb.branch_code AS invoice_branch_code,
            pa.payer_branch_id, pcb.branch_name AS payer_branch_name, pcb.branch_code AS payer_branch_code,
            COALESCE(pa.target_branch_id, i.branch_id) AS target_branch_id,
            tcb.branch_name AS target_branch_name, tcb.branch_code AS target_branch_code,
            pa.confirmed_by_user_id, cu.username AS confirmed_by_username, pa.confirmed_at::text,
            pa.amount::text, pa.from_remainder
       FROM payment_allocations pa
       JOIN invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
       LEFT JOIN customer_branches icb ON icb.company_id = i.company_id AND icb.id = i.branch_id
       LEFT JOIN customer_branches pcb ON pcb.company_id = pa.company_id AND pcb.id = pa.payer_branch_id
       LEFT JOIN customer_branches tcb ON tcb.company_id = pa.company_id AND tcb.id = COALESCE(pa.target_branch_id, i.branch_id)
       LEFT JOIN users cu ON cu.id = pa.confirmed_by_user_id
      WHERE pa.company_id = $1 AND pa.payment_id = ANY($2::BIGINT[])
        AND pa.reversed_at IS NULL`,
    [companyId, pmtIds]
  );
  const allocMap = new Map<number, any[]>();
  for (const a of allocRes.rows) {
    const pid = Number(a.payment_id);
    const list = allocMap.get(pid) ?? [];
    list.push({
      invoiceId: Number(a.invoice_id),
      invoiceNumber: a.invoice_number,
      branchId: a.invoice_branch_id !== null ? Number(a.invoice_branch_id) : null,
      branchName: a.invoice_branch_name || null,
      branchCode: a.invoice_branch_code || null,
      payerBranchId: a.payer_branch_id !== null ? Number(a.payer_branch_id) : null,
      payerBranchName: a.payer_branch_name || null,
      payerBranchCode: a.payer_branch_code || null,
      targetBranchId: a.target_branch_id !== null ? Number(a.target_branch_id) : null,
      targetBranchName: a.target_branch_name || null,
      targetBranchCode: a.target_branch_code || null,
      confirmedByUserId: a.confirmed_by_user_id !== null ? Number(a.confirmed_by_user_id) : null,
      confirmedByUsername: a.confirmed_by_username || null,
      confirmedAt: a.confirmed_at || null,
      amount: toMoneyNumber(parseDecimal4(a.amount)),
      fromRemainder: Boolean(a.from_remainder),
    });
    allocMap.set(pid, list);
  }

  return res.rows.map(r => ({
    id: Number(r.id),
    paymentNumber: r.payment_number,
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    customerCode: r.customer_code || null,
    accountRole: r.account_role || null,
    parentSchoolName: r.parent_school_name || null,
    departmentCode: r.department_code || null,
    branchId: r.branch_id !== null ? Number(r.branch_id) : null,
    branchName: r.branch_name || null,
    branchCode: r.branch_code || null,
    targetBranchId: r.target_branch_id !== null ? Number(r.target_branch_id) : null,
    targetBranchName: r.target_branch_name || null,
    targetBranchCode: r.target_branch_code || null,
    crossBranchConfirmed: Boolean(r.cross_branch_confirmed),
    allocationConfirmedByUserId:
      r.allocation_confirmed_by_user_id !== null ? Number(r.allocation_confirmed_by_user_id) : null,
    allocationConfirmedByUsername: r.allocation_confirmed_by_username || null,
    allocationConfirmedAt: r.allocation_confirmed_at || null,
    paymentDate: r.payment_date,
    amount: toMoneyNumber(parseDecimal4(r.amount)),
    amountExact: r.amount,
    paymentMethod: r.payment_method,
    referenceNumber: r.reference_number,
    depositToAccountId: Number(r.deposit_to_account_id),
    depositAccountName: r.deposit_account_name,
    discountOverride: Boolean(r.discount_override),
    isVoided: Boolean(r.is_voided),
    journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
    memo: r.memo || '',
    currencyCode: r.currency_code,
    exchangeRate: Number(r.exchange_rate),
    foreignAmount: toMoneyNumber(parseDecimal4(r.foreign_amount)),
    allocations: allocMap.get(Number(r.id)) ?? [],
  }));
}

export async function recordCustomerPayment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    branchId?: number | null;
    payerBranchId?: number | null;
    targetBranchId?: number | null;
    confirmCrossBranchAllocation?: boolean;
    paymentDate?: string;
    amount: string | number;
    paymentMethod: string;
    referenceNumber?: string | null;
    depositToAccountId?: number | null;
    currencyCode?: string | null;
    exchangeRate?: string | number | null;
    memo?: string | null;
    discountOverride?: boolean;
    discountOverrideNote?: string | null;
    idempotencyKey?: string | null;
    allocations?: Array<{ invoiceId: number; amount: string | number }>;
  }
) {
  const idem = await checkRouteIdempotency<{ payment: any }>(
    tx,
    companyId,
    'customer_payment_create',
    input.idempotencyKey,
    input
  );
  if (idem.hit) {
    return { payment: idem.response.payment, idempotentReplay: true };
  }

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const customerId = Number(input.customerId);
  const custRes = await tx.query<{ id: number; company_name: string }>(
    `SELECT id, company_name FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  const customer = custRes.rows[0];

  const hasExplicitPayer = input.payerBranchId !== undefined || input.branchId !== undefined;
  const rawPayerInput = input.payerBranchId !== undefined ? input.payerBranchId : input.branchId;
  let resolvedBranchId = await resolveCustomerBranchId(tx, companyId, customerId, rawPayerInput);
  const hasExplicitTarget = input.targetBranchId !== undefined;
  const resolvedTargetInput = hasExplicitTarget
    ? await resolveCustomerBranchId(tx, companyId, customerId, input.targetBranchId)
    : undefined;

  const custBranchesRes = await tx.query<{ id: number; branch_name: string }>(
    `SELECT id, branch_name FROM customer_branches WHERE company_id = $1 AND customer_id = $2`,
    [companyId, customerId]
  );
  const branchNameLookup = new Map<number, string>();
  for (const b of custBranchesRes.rows) {
    branchNameLookup.set(Number(b.id), b.branch_name);
  }
  const customerHasBranches = custBranchesRes.rows.length > 0;

  const paymentDate = input.paymentDate ? assertIsoDate(input.paymentDate, 'paymentDate') : todayIsoDate();
  const validMethods = ['Check', 'Credit Card', 'Cash', 'ACH / Wire', 'Mobile Money', 'Wallet', 'Bank Transfer'];
  const requestedDepositId =
    input.depositToAccountId !== undefined && input.depositToAccountId !== null
      ? input.depositToAccountId
      : ctx.bank1010;
  const resolvedDeposit = await resolveEligibleFinancialAccount(tx, companyId, requestedDepositId, {
    allowUndeposited: true,
    allowCreditCard: false,
    fieldLabel: 'depositToAccountId',
  });
  const depositAcctId = resolvedDeposit.id;
  const method = validMethods.includes(input.paymentMethod)
    ? input.paymentMethod
    : deriveLegacyPaymentMethodLabel(resolvedDeposit.category, input.paymentMethod);

  const fx = await resolveExchangeRate6(
    tx,
    companyId,
    input.currencyCode,
    ctx.baseCurrency,
    paymentDate,
    input.exchangeRate
  );

  const foreignAmt4 = parseDecimal4(input.amount);
  if (foreignAmt4 <= 0n) throw new AccountingError(400, 'Payment amount must be greater than zero');
  const cashReceivedBase4 = convertForeign4ToBase4(foreignAmt4, fx.rate6, ctx.roundingMode);

  // Validate & apply invoice allocations
  const rawAllocs = Array.isArray(input.allocations) ? input.allocations : [];
  let totalAllocatedForeignOrBase4 = 0n;
  let totalArRelievedBase4 = 0n;

  const allocRows: Array<{
    invoiceId: number;
    branchId: number | null;
    appliedBase4: bigint;
    appliedForeign4: bigint;
    originalRate6: bigint;
    invCurrency: string;
    prevPaid4: bigint;
    prevTotal4: bigint;
    prevForeignBal4: bigint;
    invoiceNumber: string;
  }> = [];

  const seenAlloc = new Set<number>();
  const allocBranchIds = new Set<number>();
  let allocNullBranchCount = 0;
  for (const alloc of rawAllocs) {
    const invId = Number(alloc.invoiceId);
    if (seenAlloc.has(invId)) {
      throw new AccountingError(400, `Invoice ${invId} appears more than once in allocations`, 'DUPLICATE_ALLOCATION');
    }
    seenAlloc.add(invId);
    const allocInput4 = parseDecimal4(alloc.amount);
    if (allocInput4 <= 0n) continue;

    const invRes = await tx.query<{
      id: number;
      customer_id: number;
      branch_id: number | null;
      invoice_number: string;
      status: string;
      is_sales_receipt: boolean;
      total: string;
      amount_paid: string;
      balance_due: string;
      currency_code: string;
      exchange_rate: string;
      foreign_balance_due: string;
    }>(
      `SELECT id, customer_id, branch_id, invoice_number, status, is_sales_receipt, total::text,
              amount_paid::text, balance_due::text, currency_code, exchange_rate::text, foreign_balance_due::text
         FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, invId]
    );
    if (invRes.rows.length === 0) throw new AccountingError(404, `Invoice ${invId} not found`);
    const inv = invRes.rows[0];
    if (Number(inv.customer_id) !== customerId) {
      throw new AccountingError(400, `Invoice ${inv.invoice_number} belongs to a different customer`);
    }
    if (inv.status === 'voided' || inv.is_sales_receipt) {
      throw new AccountingError(409, `Invoice ${inv.invoice_number} cannot receive payments`);
    }
    const invBranchId = inv.branch_id !== null ? Number(inv.branch_id) : null;
    if (invBranchId !== null) allocBranchIds.add(invBranchId);
    else allocNullBranchCount++;

    const invBal4 = parseDecimal4(inv.balance_due);
    const invRate6 = parseDecimal6(inv.exchange_rate);

    let appliedBase4: bigint;
    let appliedForeign4: bigint;
    if (inv.currency_code === fx.currencyCode && inv.currency_code !== ctx.baseCurrency) {
      appliedForeign4 = allocInput4;
      const invForeignBal4 = parseDecimal4(inv.foreign_balance_due);
      if (appliedForeign4 > invForeignBal4) {
        throw new AccountingError(400, `Allocation exceeds foreign balance due on ${inv.invoice_number}`);
      }
      appliedBase4 =
        appliedForeign4 === invForeignBal4
          ? invBal4
          : convertForeign4ToBase4(appliedForeign4, invRate6, ctx.roundingMode);
    } else {
      appliedBase4 = allocInput4;
      appliedForeign4 = allocInput4;
      if (appliedBase4 > invBal4) {
        throw new AccountingError(
          400,
          `Allocation ${formatDecimal2(appliedBase4)} exceeds balance due ${formatDecimal2(invBal4)} on ${inv.invoice_number}`
        );
      }
    }

    totalAllocatedForeignOrBase4 += allocInput4;
    totalArRelievedBase4 += appliedBase4;
    allocRows.push({
      invoiceId: invId,
      branchId: invBranchId,
      appliedBase4,
      appliedForeign4,
      originalRate6: invRate6,
      invCurrency: inv.currency_code,
      prevPaid4: parseDecimal4(inv.amount_paid),
      prevTotal4: parseDecimal4(inv.total),
      prevForeignBal4: parseDecimal4(inv.foreign_balance_due),
      invoiceNumber: inv.invoice_number,
    });
  }

  // Legacy callers that omit branchId/payerBranchId inherit a single target branch automatically;
  // when a paying billing account is explicitly chosen (including Head Office = null), preserve it.
  if (!hasExplicitPayer && resolvedBranchId == null && allocBranchIds.size === 1 && allocNullBranchCount === 0) {
    resolvedBranchId = Array.from(allocBranchIds)[0];
  }
  if (!hasExplicitPayer && resolvedBranchId == null) {
    const memoBranch = extractBranchNameFromNotes(input.memo);
    if (memoBranch) {
      const bRes = await tx.query<{ id: number }>(
        `SELECT id FROM customer_branches WHERE company_id = $1 AND customer_id = $2 AND LOWER(branch_name) = LOWER($3) LIMIT 1`,
        [companyId, customerId, memoBranch]
      );
      if (bRes.rows.length > 0) resolvedBranchId = Number(bRes.rows[0].id);
    }
  }

  if (totalAllocatedForeignOrBase4 > foreignAmt4) {
    throw new AccountingError(400, 'Total invoice allocations cannot exceed payment amount', 'ALLOCATION_EXCEEDS_PAYMENT');
  }

  // Unapplied remainder (if overpayment or unallocated deposit on customer account)
  const remainderForeignOrBase4 = foreignAmt4 - totalAllocatedForeignOrBase4;
  const remainderBase4 = convertForeign4ToBase4(remainderForeignOrBase4, fx.rate6, ctx.roundingMode);
  const totalArCredit4 = totalArRelievedBase4 + remainderBase4;
  const fxDiff4 = cashReceivedBase4 - totalArCredit4; // > 0 => FX Gain, < 0 => FX Loss

  const payerBranchId = resolvedBranchId ?? null;
  const unappliedTargetBranchId =
    hasExplicitTarget ? (resolvedTargetInput ?? null) : payerBranchId;

  const distinctTargetAccounts = new Set<string>();
  for (const a of allocRows) {
    distinctTargetAccounts.add(a.branchId !== null ? String(a.branchId) : 'HEAD_OFFICE');
  }
  if (remainderForeignOrBase4 > 0n || allocRows.length === 0) {
    distinctTargetAccounts.add(unappliedTargetBranchId !== null ? String(unappliedTargetBranchId) : 'HEAD_OFFICE');
  }

  const hasCrossBranchAlloc = allocRows.some(a => (a.branchId ?? null) !== payerBranchId);
  const hasCrossBranchUnapplied =
    (remainderForeignOrBase4 > 0n || allocRows.length === 0) &&
    (unappliedTargetBranchId ?? null) !== payerBranchId;
  const isSplitAcrossAccounts = distinctTargetAccounts.size > 1;
  const requiresCrossBranchConfirmation =
    (customerHasBranches || hasExplicitTarget) &&
    (hasCrossBranchAlloc || hasCrossBranchUnapplied || isSplitAcrossAccounts);

  if (requiresCrossBranchConfirmation && !input.confirmCrossBranchAllocation) {
    const payerLabel = payerBranchId != null ? (branchNameLookup.get(payerBranchId) || `Branch #${payerBranchId}`) : 'Head Office';
    throw new AccountingError(
      409,
      `Payment is from ${payerLabel} but settles another billing account. Please confirm the receiving billing account(s) before posting.`,
      'CROSS_BRANCH_CONFIRMATION_REQUIRED'
    );
  }

  // Payment-level target_branch_id holds where any unapplied balance sits (or single target branch).
  const singleAllocTarget =
    allocRows.length > 0 && distinctTargetAccounts.size === 1
      ? allocRows[0].branchId
      : null;
  const paymentTargetBranchId =
    remainderForeignOrBase4 > 0n || allocRows.length === 0
      ? unappliedTargetBranchId
      : hasExplicitTarget
        ? (resolvedTargetInput ?? null)
        : singleAllocTarget;

  const crossBranchConfirmed = Boolean(requiresCrossBranchConfirmation && input.confirmCrossBranchAllocation);
  const confirmedByUserId = crossBranchConfirmed ? actor.userId : null;

  const paymentNumber = await generateNextDocNumber(tx, companyId, 'payments', 'payment_number', 'PMT');

  const pmtIns = await tx.query<{ id: number }>(
    `INSERT INTO payments (
       company_id, payment_number, customer_id, branch_id, target_branch_id,
       cross_branch_confirmed, allocation_confirmed_by_user_id, allocation_confirmed_at,
       payment_date, amount, payment_method, reference_number, deposit_to_account_id,
       discount_override, discount_override_note, memo, currency_code, exchange_rate, foreign_amount
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, CASE WHEN $6 THEN NOW() ELSE NULL END,
       $8::DATE, $9::NUMERIC(19,4), $10, $11, $12,
       $13, $14, $15, $16, $17::NUMERIC(19,6), $18::NUMERIC(19,4)
     ) RETURNING id`,
    [
      companyId,
      paymentNumber,
      customerId,
      payerBranchId,
      paymentTargetBranchId,
      crossBranchConfirmed,
      confirmedByUserId,
      paymentDate,
      formatDecimal4(cashReceivedBase4),
      method,
      input.referenceNumber?.trim() || null,
      depositAcctId,
      Boolean(input.discountOverride),
      input.discountOverrideNote?.trim() || null,
      input.memo?.trim() || null,
      fx.currencyCode,
      fx.rateStr,
      formatDecimal4(foreignAmt4),
    ]
  );
  const paymentId = Number(pmtIns.rows[0].id);

  for (const a of allocRows) {
    const lineIsCrossBranch = (a.branchId ?? null) !== payerBranchId || crossBranchConfirmed;
    try {
      await tx.query(
        `INSERT INTO payment_allocations (
           company_id, payment_id, invoice_id, amount, from_remainder,
           payer_branch_id, target_branch_id, confirmed_by_user_id, confirmed_at
         ) VALUES (
           $1, $2, $3, $4::NUMERIC(19,4), FALSE,
           $5, $6, $7, CASE WHEN $8 THEN NOW() ELSE NULL END
         )`,
        [
          companyId,
          paymentId,
          a.invoiceId,
          formatDecimal4(a.appliedBase4),
          payerBranchId,
          a.branchId,
          lineIsCrossBranch ? actor.userId : null,
          lineIsCrossBranch,
        ]
      );
    } catch (err: any) {
      if (err?.code === '23505' || String(err?.message || '').includes('uq_payment_alloc_pair')) {
        throw new AccountingError(
          409,
          `This payment is already allocated to invoice ${a.invoiceNumber}.`,
          'ALLOCATION_ALREADY_EXISTS_FOR_INVOICE'
        );
      }
      throw err;
    }
    const nextPaid4 = a.prevPaid4 + a.appliedBase4;
    const nextBal4 = a.prevTotal4 - nextPaid4;
    const nextStatus = nextBal4 === 0n ? 'paid' : 'partial';
    const nextForeignBal4 =
      a.prevForeignBal4 > a.appliedForeign4 ? a.prevForeignBal4 - a.appliedForeign4 : 0n;

    await tx.query(
      `UPDATE invoices
          SET amount_paid = $3::NUMERIC(19,4),
              balance_due = $4::NUMERIC(19,4),
              foreign_balance_due = $5::NUMERIC(19,4),
              status = $6
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        a.invoiceId,
        formatDecimal4(nextPaid4),
        formatDecimal4(nextBal4),
        formatDecimal4(nextForeignBal4),
        nextStatus,
      ]
    );
    if (nextBal4 === 0n) {
      await tryQualifyAndAwardInvoiceReferral(tx, companyId, actor, a.invoiceId);
    }
  }

  // Post Double-Entry Journal: Dr Bank, Cr AR (+ realized FX Gain/Loss if any)
  const jeLines: JournalLineInput[] = [
    {
      accountId: depositAcctId,
      debit: formatDecimal4(cashReceivedBase4),
      credit: '0.0000',
      description: `Customer Payment Deposit — ${paymentNumber}`,
      partyType: 'customer',
      partyId: customerId,
    },
    {
      accountId: ctx.ar1100,
      debit: '0.0000',
      credit: formatDecimal4(totalArCredit4),
      description: `Accounts Receivable Relief — ${paymentNumber}`,
      partyType: 'customer',
      partyId: customerId,
    },
  ];
  if (fxDiff4 > 0n) {
    jeLines.push({
      accountId: ctx.fxGain4900,
      debit: '0.0000',
      credit: formatDecimal4(fxDiff4),
      description: `Realized FX Gain on Settlement — ${paymentNumber}`,
    });
  } else if (fxDiff4 < 0n) {
    jeLines.push({
      accountId: ctx.fxLoss6900,
      debit: formatDecimal4(-fxDiff4),
      credit: '0.0000',
      description: `Realized FX Loss on Settlement — ${paymentNumber}`,
    });
  }

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate: paymentDate,
    description: `Payment ${paymentNumber} from ${customer.company_name}`,
    reference: input.referenceNumber?.trim() || paymentNumber,
    sourceType: 'payment',
    sourceId: paymentId,
    idempotencyKey: `pmt-je-${companyId}-${paymentId}`,
    lines: jeLines,
  });

  await tx.query(`UPDATE payments SET journal_txn_id = $3 WHERE company_id = $1 AND id = $2`, [
    companyId,
    paymentId,
    postedJe.transaction.id,
  ]);

  if (resolvedDeposit.accountType === 'Bank') {
    const baRes = await tx.query<{ id: number }>(
      `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
      [companyId, depositAcctId]
    );
    const btIns = await tx.query<{ id: number }>(
      `INSERT INTO bank_transactions (
         company_id, account_id, bank_account_id, txn_date, payee, txn_type,
         ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, customer_id, category
       ) VALUES (
         $1, $2, $3, $4::DATE, $5, 'Payment',
         $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9, $10, $11, 'Accounts Receivable'
       ) RETURNING id`,
      [
        companyId,
        depositAcctId,
        baRes.rows[0] ? Number(baRes.rows[0].id) : null,
        paymentDate,
        customer.company_name,
        input.referenceNumber?.trim() || paymentNumber,
        input.memo?.trim() || `Customer Payment ${paymentNumber}`,
        formatDecimal4(cashReceivedBase4),
        ctx.ar1100,
        postedJe.transaction.id,
        customerId,
      ]
    );
    await tx.query(
      `UPDATE payments SET deposited_bank_txn_id = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, paymentId, Number(btIns.rows[0].id)]
    );
  }

  await recalculateCustomerBalance(tx, companyId, customerId);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_PAYMENT_POSTED',
    tableName: 'payments',
    recordId: paymentId,
    newValues: {
      paymentNumber,
      customerId,
      payerBranchId,
      targetBranchId: paymentTargetBranchId,
      crossBranchConfirmed,
      amount: formatDecimal4(cashReceivedBase4),
      fxDiff: formatDecimal4(fxDiff4),
      allocations: allocRows.map(a => ({
        invoiceId: a.invoiceId,
        targetBranchId: a.branchId,
        amount: formatDecimal4(a.appliedBase4),
      })),
      journalTxnId: postedJe.transaction.id,
    },
  });

  const all = await listPayments(tx, companyId, customerId);
  const created = all.find(p => p.id === paymentId)!;
  await saveRouteIdempotency(
    tx,
    companyId,
    'customer_payment_create',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    { payment: created },
    actor.userId
  );

  return { payment: created, idempotentReplay: false };
}

export async function listUnappliedPayments(
  tx: Transaction,
  companyId: number,
  customerId: number
) {
  const res = await tx.query<{
    id: number;
    payment_number: string;
    payment_date: string;
    amount: string;
    currency_code: string;
    payment_method: string;
    reference_number: string | null;
    branch_id: number | null;
    branch_name: string | null;
    branch_code: string | null;
    target_branch_id: number | null;
    target_branch_name: string | null;
    target_branch_code: string | null;
    unapplied: string;
  }>(
    `SELECT p.id, p.payment_number, p.payment_date::text, p.amount::text, p.currency_code,
            p.payment_method, p.reference_number,
            p.branch_id, cb.branch_name, cb.branch_code,
            p.target_branch_id, tcb.branch_name AS target_branch_name, tcb.branch_code AS target_branch_code,
            (p.amount - COALESCE(alloc.alloc_sum, 0))::NUMERIC(19,4)::text AS unapplied
       FROM payments p
       LEFT JOIN customer_branches cb ON cb.company_id = p.company_id AND cb.id = p.branch_id
       LEFT JOIN customer_branches tcb ON tcb.company_id = p.company_id AND tcb.id = p.target_branch_id
       LEFT JOIN (
         SELECT payment_id, SUM(amount) AS alloc_sum
           FROM payment_allocations
          WHERE company_id = $1
            AND reversed_at IS NULL
          GROUP BY payment_id
       ) alloc ON alloc.payment_id = p.id
      WHERE p.company_id = $1 AND p.customer_id = $2 AND p.is_voided = FALSE
        AND p.amount - COALESCE(alloc.alloc_sum, 0) > 0
      ORDER BY p.payment_date ASC, p.id ASC`,
    [companyId, customerId]
  );
  return res.rows.map(r => {
    const branchId = r.branch_id !== null ? Number(r.branch_id) : null;
    const targetBranchId = r.target_branch_id !== null ? Number(r.target_branch_id) : null;
    const effectiveBranchId = targetBranchId ?? branchId;
    const effectiveBranchName =
      targetBranchId !== null ? (r.target_branch_name || null) : (r.branch_name || null);
    const effectiveBranchCode =
      targetBranchId !== null ? (r.target_branch_code || null) : (r.branch_code || null);
    return {
      paymentId: Number(r.id),
      paymentNumber: r.payment_number,
      paymentDate: r.payment_date,
      amount: toMoneyNumber(parseDecimal4(r.amount)),
      unapplied: toMoneyNumber(parseDecimal4(r.unapplied)),
      currencyCode: r.currency_code,
      paymentMethod: r.payment_method,
      referenceNumber: r.reference_number || '',
      branchId,
      branchName: r.branch_name || null,
      branchCode: r.branch_code || null,
      targetBranchId,
      targetBranchName: r.target_branch_name || null,
      targetBranchCode: r.target_branch_code || null,
      effectiveBranchId,
      effectiveBranchName,
      effectiveBranchCode,
    };
  });
}

/**
 * Applies previously-received unapplied cash to a specific open invoice.
 * The receipt already posted Dr Bank / Cr AR, so this only moves the
 * allocation record and invoice balances — no second journal is posted (D-5).
 */
export async function applyUnappliedPaymentToInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paymentId: number,
  input: { invoiceId: number; amount?: string | number | null; confirmCrossBranchAllocation?: boolean }
) {
  const paymentRes = await tx.query<{
    id: number;
    payment_number: string;
    customer_id: number;
    branch_id: number | null;
    target_branch_id: number | null;
    amount: string;
    is_voided: boolean;
  }>(
    `SELECT id, payment_number, customer_id, branch_id, target_branch_id, amount::text, is_voided
       FROM payments WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, paymentId]
  );
  if (paymentRes.rows.length === 0) {
    throw new AccountingError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
  }
  const payment = paymentRes.rows[0];
  if (payment.is_voided) {
    throw new AccountingError(409, 'Voided payments cannot be allocated', 'PAYMENT_VOIDED');
  }

  const allocatedRes = await tx.query<{ allocated: string }>(
    `SELECT COALESCE(SUM(amount), 0)::NUMERIC(19,4)::text AS allocated
       FROM payment_allocations WHERE company_id = $1 AND payment_id = $2 AND reversed_at IS NULL`,
    [companyId, paymentId]
  );
  const unapplied4 = parseDecimal4(payment.amount) - parseDecimal4(allocatedRes.rows[0].allocated);
  if (unapplied4 <= 0n) {
    throw new AccountingError(409, 'Payment has no unapplied balance', 'PAYMENT_FULLY_ALLOCATED');
  }

  const invoiceId = Number(input.invoiceId);
  if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
    throw new AccountingError(400, 'Valid invoiceId is required', 'INVALID_INVOICE');
  }
  const invoiceRes = await tx.query<{
    id: number;
    invoice_number: string;
    customer_id: number;
    branch_id: number | null;
    status: string;
    is_sales_receipt: boolean;
    total: string;
    amount_paid: string;
    balance_due: string;
    currency_code: string;
    exchange_rate: string;
    foreign_balance_due: string;
  }>(
    `SELECT id, invoice_number, customer_id, branch_id, status, is_sales_receipt, total::text,
            amount_paid::text, balance_due::text, currency_code, exchange_rate::text,
            foreign_balance_due::text
       FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, invoiceId]
  );
  if (invoiceRes.rows.length === 0) {
    throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
  }
  const invoice = invoiceRes.rows[0];
  if (Number(invoice.customer_id) !== Number(payment.customer_id)) {
    throw new AccountingError(400, 'Invoice belongs to a different customer', 'CUSTOMER_MISMATCH');
  }
  if (invoice.status === 'voided' || invoice.is_sales_receipt) {
    throw new AccountingError(409, 'Invoice cannot receive an allocation', 'INVOICE_NOT_ALLOCATABLE');
  }

  const originalPayerBranchId = payment.branch_id !== null ? Number(payment.branch_id) : null;
  const effectiveSourceBranchId =
    payment.target_branch_id !== null ? Number(payment.target_branch_id) : originalPayerBranchId;
  const invoiceBranchId = invoice.branch_id !== null ? Number(invoice.branch_id) : null;
  const isCrossBranch =
    effectiveSourceBranchId !== invoiceBranchId || originalPayerBranchId !== invoiceBranchId;

  if (effectiveSourceBranchId !== invoiceBranchId && !input.confirmCrossBranchAllocation) {
    throw new AccountingError(
      409,
      'Unapplied payment belongs to a different billing account than the target invoice. Please confirm cross-branch allocation.',
      'CROSS_BRANCH_CONFIRMATION_REQUIRED'
    );
  }

  const balanceDue4 = parseDecimal4(invoice.balance_due);
  const requested4 = input.amount !== undefined && input.amount !== null && input.amount !== ''
    ? parseDecimal4(input.amount)
    : (unapplied4 < balanceDue4 ? unapplied4 : balanceDue4);
  if (requested4 <= 0n) {
    throw new AccountingError(400, 'Allocation amount must be greater than zero', 'INVALID_ALLOCATION');
  }
  if (requested4 > unapplied4) {
    throw new AccountingError(400, 'Allocation exceeds unapplied payment balance', 'ALLOCATION_EXCEEDS_UNAPPLIED');
  }
  if (requested4 > balanceDue4) {
    throw new AccountingError(400, 'Allocation exceeds invoice balance due', 'ALLOCATION_EXCEEDS_INVOICE');
  }

  const { roundingMode: pmtRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const invRate6 = parseDecimal6(invoice.exchange_rate);
  const appliedForeign4 =
    requested4 === balanceDue4
      ? parseDecimal4(invoice.foreign_balance_due)
      : parseDecimal4(invoice.foreign_balance_due) === balanceDue4
      ? requested4
      : divRoundBigInt(requested4 * 1000000n, invRate6 > 0n ? invRate6 : 1000000n, pmtRoundingMode);

  const idemKey = `apply-pmt-${paymentId}-inv-${invoiceId}-amt-${formatDecimal4(requested4)}-cb-${Boolean(input.confirmCrossBranchAllocation)}`;
  const idem = await checkRouteIdempotency<any>(tx, companyId, 'payment_apply', idemKey, {
    paymentId,
    invoiceId,
    amount: formatDecimal4(requested4),
    confirmCrossBranchAllocation: Boolean(input.confirmCrossBranchAllocation),
  });
  if (idem.hit) {
    return idem.response;
  }

  const confirmedByUserId = isCrossBranch || input.confirmCrossBranchAllocation ? actor.userId : null;
  try {
    await tx.query(
      `INSERT INTO payment_allocations (
         company_id, payment_id, invoice_id, amount, from_remainder,
         payer_branch_id, target_branch_id, confirmed_by_user_id, confirmed_at
       ) VALUES (
         $1, $2, $3, $4::NUMERIC(19,4), TRUE,
         $5, $6, $7, CASE WHEN $8 THEN NOW() ELSE NULL END
       )`,
      [
        companyId,
        paymentId,
        invoiceId,
        formatDecimal4(requested4),
        originalPayerBranchId,
        invoiceBranchId,
        confirmedByUserId,
        Boolean(confirmedByUserId),
      ]
    );
  } catch (err: any) {
    if (err?.code === '23505' || String(err?.message || '').includes('uq_payment_alloc_pair')) {
      throw new AccountingError(
        409,
        `Payment ${payment.payment_number} already has an allocation for invoice ${invoice.invoice_number}.`,
        'ALLOCATION_ALREADY_EXISTS_FOR_INVOICE'
      );
    }
    throw err;
  }

  if (isCrossBranch && input.confirmCrossBranchAllocation) {
    await tx.query(
      `UPDATE payments
          SET cross_branch_confirmed = TRUE,
              allocation_confirmed_by_user_id = COALESCE(allocation_confirmed_by_user_id, $3),
              allocation_confirmed_at = COALESCE(allocation_confirmed_at, NOW())
        WHERE company_id = $1 AND id = $2`,
      [companyId, paymentId, actor.userId]
    );
  }

  const nextPaid4 = parseDecimal4(invoice.amount_paid) + requested4;
  const nextBalance4 = balanceDue4 - requested4;
  const nextForeignBalance4 =
    parseDecimal4(invoice.foreign_balance_due) > appliedForeign4
      ? parseDecimal4(invoice.foreign_balance_due) - appliedForeign4
      : 0n;
  await tx.query(
    `UPDATE invoices
        SET amount_paid = $3::NUMERIC(19,4),
            balance_due = $4::NUMERIC(19,4),
            foreign_balance_due = $5::NUMERIC(19,4),
            status = $6
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      invoiceId,
      formatDecimal4(nextPaid4),
      formatDecimal4(nextBalance4),
      formatDecimal4(nextForeignBalance4),
      nextBalance4 === 0n ? 'paid' : 'partial',
    ]
  );

  await recalculateCustomerBalance(tx, companyId, Number(payment.customer_id));
  if (nextBalance4 === 0n) {
    await tryQualifyAndAwardInvoiceReferral(tx, companyId, actor, invoiceId);
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_PAYMENT_ALLOCATED',
    tableName: 'payment_allocations',
    recordId: paymentId,
    newValues: {
      paymentNumber: payment.payment_number,
      invoiceId,
      invoiceNumber: invoice.invoice_number,
      payerBranchId: originalPayerBranchId,
      targetBranchId: invoiceBranchId,
      isCrossBranch,
      confirmedByUserId,
      amount: formatDecimal4(requested4),
      remainingUnapplied: formatDecimal4(unapplied4 - requested4),
    },
  });

  const result = {
    paymentId,
    paymentNumber: payment.payment_number,
    invoiceId,
    invoiceNumber: invoice.invoice_number,
    payerBranchId: originalPayerBranchId,
    targetBranchId: invoiceBranchId,
    isCrossBranch,
    confirmedByUsername: confirmedByUserId ? actor.username : null,
    amount: toMoneyNumber(requested4),
    invoiceBalanceDue: toMoneyNumber(nextBalance4),
    remainingUnapplied: toMoneyNumber(unapplied4 - requested4),
    invoiceStatus: nextBalance4 === 0n ? 'paid' : 'partial',
  };
  await saveRouteIdempotency(
    tx, companyId, 'payment_apply', idemKey, idem.payloadHash, 200, result, actor.userId
  );
  return result;
}

export async function voidCustomerPayment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paymentId: number,
  reason?: string
) {
  const pRes = await tx.query<{
    id: number;
    payment_number: string;
    customer_id: number;
    is_voided: boolean;
    journal_txn_id: number | null;
  }>(
    `SELECT id, payment_number, customer_id, is_voided, journal_txn_id
       FROM payments WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, paymentId]
  );
  if (pRes.rows.length === 0) throw new AccountingError(404, 'Payment not found');
  const p = pRes.rows[0];
  if (p.is_voided) throw new AccountingError(409, `Payment ${p.payment_number} is already voided`);

  let reversalJournalId: number | null = null;
  if (p.journal_txn_id) {
    const rev = await reverseJournalEntry(tx, companyId, actor, Number(p.journal_txn_id), {
      reason: reason || `Void customer payment ${p.payment_number}`,
      idempotencyKey: `void-pmt-${p.journal_txn_id}`,
    });
    reversalJournalId = rev.reversal.id;
    await tx.query(
      `UPDATE bank_transactions SET status = 'voided' WHERE company_id = $1 AND journal_txn_id = $2`,
      [companyId, p.journal_txn_id]
    );
  }

  // Restore allocated invoice balances
  const allocs = await tx.query<{ invoice_id: number; amount: string }>(
    `SELECT invoice_id, amount::text FROM payment_allocations WHERE company_id = $1 AND payment_id = $2 AND reversed_at IS NULL`,
    [companyId, paymentId]
  );
  for (const a of allocs.rows) {
    const invRes = await tx.query<{
      total: string;
      amount_paid: string;
      status: string;
      due_date: string;
      currency_code: string;
      exchange_rate: string;
      foreign_total: string;
    }>(
      `SELECT total::text, amount_paid::text, status, due_date::text, currency_code, exchange_rate::text, foreign_total::text
         FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, Number(a.invoice_id)]
    );
    if (invRes.rows.length > 0) {
      const total4 = parseDecimal4(invRes.rows[0].total);
      const curPaid4 = parseDecimal4(invRes.rows[0].amount_paid);
      const alloc4 = parseDecimal4(a.amount);
      const curStatus = invRes.rows[0].status;
      const nextPaid4 = curPaid4 >= alloc4 ? curPaid4 - alloc4 : 0n;
      const nextBal4 = total4 - nextPaid4;
      const todayIso = todayIsoDate();
      const isOverdue = nextBal4 > 0n && invRes.rows[0].due_date < todayIso;
      const nextStatus =
        curStatus === 'disputed' || curStatus === 'written_off'
          ? curStatus
          : nextBal4 === 0n
            ? 'paid'
            : isOverdue
              ? 'overdue'
              : nextPaid4 === 0n
                ? 'sent'
                : 'partial';
      const { roundingMode: voidPmtRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
      const invRate6 = parseDecimal6(invRes.rows[0].exchange_rate || '1');
      const nextForeignBal4 =
        nextBal4 === 0n
          ? 0n
          : invRate6 === 1000000n || total4 === parseDecimal4(invRes.rows[0].foreign_total)
          ? nextBal4
          : divRoundBigInt(nextBal4 * 1000000n, invRate6 > 0n ? invRate6 : 1000000n, voidPmtRoundingMode);
      await tx.query(
        `UPDATE invoices
            SET amount_paid = $3::NUMERIC(19,4),
                balance_due = $4::NUMERIC(19,4),
                foreign_balance_due = $5::NUMERIC(19,4),
                status = $6
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(a.invoice_id), formatDecimal4(nextPaid4), formatDecimal4(nextBal4), formatDecimal4(nextForeignBal4), nextStatus]
      );
    }
  }

  await tx.query(`UPDATE payments SET is_voided = TRUE WHERE company_id = $1 AND id = $2`, [companyId, paymentId]);
  await recalculateCustomerBalance(tx, companyId, Number(p.customer_id));

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_PAYMENT_VOIDED',
    tableName: 'payments',
    recordId: paymentId,
    oldValues: { isVoided: false },
    newValues: { isVoided: true, reason: reason || null, reversalJournalId },
  });

  const all = await listPayments(tx, companyId, Number(p.customer_id));
  return { payment: all.find(x => x.id === paymentId)!, reversalJournalId };
}

// ============================================================================
// CREDIT MEMOS & CREDIT APPLICATIONS
// ============================================================================

export async function listCreditMemos(tx: Transaction, companyId: number, customerId?: number) {
  const res = await tx.query<any>(
    `SELECT cm.id, cm.credit_number, cm.customer_id, c.company_name AS customer_name,
            cm.branch_id, cb.branch_name, cb.branch_code,
            cm.credit_date::text, cm.status, cm.subtotal::text, cm.tax_rate::text,
            cm.tax_amount::text, cm.total::text, cm.remaining_credit::text,
            COALESCE(cm.currency_code, c.currency_code, 'MWK') AS currency_code,
            COALESCE(cm.exchange_rate, 1)::text AS exchange_rate,
            COALESCE(cm.foreign_total, cm.total)::text AS foreign_total,
            COALESCE(cm.foreign_remaining_credit, cm.remaining_credit)::text AS foreign_remaining_credit,
            cm.journal_txn_id, cm.memo
       FROM credit_memos cm
       JOIN customers c ON c.company_id = cm.company_id AND c.id = cm.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = cm.company_id AND cb.id = cm.branch_id
      WHERE cm.company_id = $1 ${customerId ? 'AND cm.customer_id = $2' : ''}
      ORDER BY cm.credit_date DESC, cm.id DESC`,
    customerId ? [companyId, customerId] : [companyId]
  );
  return res.rows.map(r => {
    const total = toMoneyNumber(parseDecimal4(r.total));
    const remainingCredit = toMoneyNumber(parseDecimal4(r.remaining_credit));
    const appliedCredit = Math.max(0, Number((total - remainingCredit).toFixed(4)));
    return {
      id: Number(r.id),
      creditNumber: r.credit_number,
      customerId: Number(r.customer_id),
      customerName: r.customer_name,
      branchId: r.branch_id !== null ? Number(r.branch_id) : null,
      branchName: r.branch_name || null,
      branchCode: r.branch_code || null,
      creditDate: r.credit_date,
      status: r.status,
      subtotal: toMoneyNumber(parseDecimal4(r.subtotal)),
      taxAmount: toMoneyNumber(parseDecimal4(r.tax_amount)),
      total,
      appliedCredit,
      remainingCredit,
      currencyCode: r.currency_code || 'MWK',
      exchangeRate: Number(r.exchange_rate || 1),
      foreignTotal: toMoneyNumber(parseDecimal4(r.foreign_total)),
      foreignRemainingCredit: toMoneyNumber(parseDecimal4(r.foreign_remaining_credit)),
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      memo: r.memo || '',
    };
  });
}

export async function createCreditMemo(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    branchId?: number | null;
    creditDate?: string;
    taxRate?: string | number;
    currencyCode?: string | null;
    exchangeRate?: string | number | null;
    memo?: string | null;
    idempotencyKey?: string | null;
    lines: Array<{
      itemId?: number | null;
      description: string;
      quantity: string | number;
      rate: string | number;
      incomeAccountId?: number | null;
    }>;
    /**
     * Inspected customer returns tied to the original sale invoice. Restocked
     * goods are valued at the original FIFO issue cost; scrap/quarantine never
     * changes inventory.
     */
    returns?: Array<{
      itemId: number;
      quantity: string | number;
      variantId?: number | null;
      originalInvoiceId?: number | null;
      disposition?: 'restock' | 'scrap' | 'quarantine' | 'return_to_supplier';
      conditionNotes?: string | null;
    }>;
  }
) {
  const idem = await checkRouteIdempotency<{ creditMemo: any }>(
    tx,
    companyId,
    'credit_memo_create',
    input.idempotencyKey,
    input
  );
  if (idem.hit) return { creditMemo: idem.response.creditMemo, idempotentReplay: true };

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const customerId = Number(input.customerId);
  const custRes = await tx.query<{ id: number; company_name: string; currency_code: string }>(
    `SELECT id, company_name, currency_code FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) throw new AccountingError(404, 'Customer not found');
  const customer = custRes.rows[0];
  let resolvedBranchId = await resolveCustomerBranchId(tx, companyId, customerId, input.branchId);
  if (resolvedBranchId == null) {
    const memoBranch = extractBranchNameFromNotes(input.memo);
    if (memoBranch) {
      const bRes = await tx.query<{ id: number }>(
        `SELECT id FROM customer_branches WHERE company_id = $1 AND customer_id = $2 AND LOWER(branch_name) = LOWER($3) LIMIT 1`,
        [companyId, customerId, memoBranch]
      );
      if (bRes.rows.length > 0) resolvedBranchId = Number(bRes.rows[0].id);
    }
  }

  const creditDate = input.creditDate ? assertIsoDate(input.creditDate, 'creditDate') : todayIsoDate();
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new AccountingError(400, 'At least one credit memo line is required');
  }

  const fx = await resolveExchangeRate6(
    tx,
    companyId,
    input.currencyCode || ctx.baseCurrency,
    ctx.baseCurrency,
    creditDate,
    input.exchangeRate
  );

  let foreignSubtotal4 = 0n;
  let baseSubtotal4 = 0n;
  const revReversalByAcct = new Map<number, bigint>();
  const lineRows: Array<{
    itemId: number | null;
    description: string;
    quantity6: bigint;
    rate4: bigint;
    amount4: bigint;
  }> = [];

  for (const raw of input.lines) {
    const qty6 = parseDecimal6(raw.quantity);
    const rate4 = parseDecimal4(raw.rate);
    const foreignAmt4 = multiplyQty6ByRate4(qty6, rate4, ctx.roundingMode);
    if (foreignAmt4 <= 0n) throw new AccountingError(400, 'Credit memo line amount must be positive');
    const baseRate4 = convertForeign4ToBase4(rate4, fx.rate6, ctx.roundingMode);
    const baseAmt4 = convertForeign4ToBase4(foreignAmt4, fx.rate6, ctx.roundingMode);
    foreignSubtotal4 += foreignAmt4;
    baseSubtotal4 += baseAmt4;
    const acctId = raw.incomeAccountId ? Number(raw.incomeAccountId) : ctx.revenue4000;
    revReversalByAcct.set(acctId, (revReversalByAcct.get(acctId) ?? 0n) + baseAmt4);
    lineRows.push({
      itemId: raw.itemId ? Number(raw.itemId) : null,
      description: String(raw.description || '').trim() || 'Sales Credit',
      quantity6: qty6,
      rate4: baseRate4,
      amount4: baseAmt4,
    });
  }

  const taxRate6 = parseDecimal6(input.taxRate ?? 0);
  const foreignTax4 = computeTax4(foreignSubtotal4, taxRate6, ctx.roundingMode);
  const foreignTotal4 = foreignSubtotal4 + foreignTax4;
  const tax4 = convertForeign4ToBase4(foreignTax4, fx.rate6, ctx.roundingMode);
  const subtotal4 = baseSubtotal4;
  const total4 = subtotal4 + tax4;
  const creditNumber = await generateNextDocNumber(tx, companyId, 'credit_memos', 'credit_number', 'CM');

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO credit_memos (
       company_id, credit_number, customer_id, branch_id, credit_date, status,
       subtotal, tax_rate, tax_amount, total, remaining_credit, memo,
       currency_code, exchange_rate, foreign_total, foreign_remaining_credit
     ) VALUES ($1, $2, $3, $4, $5::DATE, 'open', $6::NUMERIC(19,4), $7::NUMERIC(9,6), $8::NUMERIC(19,4), $9::NUMERIC(19,4), $9::NUMERIC(19,4), $10, $11, $12::NUMERIC(19,6), $13::NUMERIC(19,4), $13::NUMERIC(19,4))
     RETURNING id`,
    [
      companyId,
      creditNumber,
      customerId,
      resolvedBranchId,
      creditDate,
      formatDecimal4(subtotal4),
      formatDecimal6(taxRate6),
      formatDecimal4(tax4),
      formatDecimal4(total4),
      input.memo?.trim() || null,
      fx.currencyCode,
      fx.rateStr,
      formatDecimal4(foreignTotal4),
    ]
  );
  const cmId = Number(ins.rows[0].id);

  for (const l of lineRows) {
    await tx.query(
      `INSERT INTO credit_memo_lines (company_id, credit_memo_id, item_id, description, quantity, rate, amount)
       VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6), $6::NUMERIC(19,4), $7::NUMERIC(19,4))`,
      [companyId, cmId, l.itemId, l.description, formatDecimal6(l.quantity6), formatDecimal4(l.rate4), formatDecimal4(l.amount4)]
    );
  }

  // Customer-return inspection and disposition. Restocking reverses the
  // original FIFO issue cost into the exact lots that supplied the sale and
  // debits inventory / credits COGS by that same original value.
  const restockPairs = new Map<string, { assetAccountId: number; cogsAccountId: number; amount4: bigint }>();
  if (Array.isArray(input.returns) && input.returns.length > 0) {
    for (const raw of input.returns) {
      const itemId = Number(raw.itemId);
      const qty6 = parseDecimal6(raw.quantity);
      if (qty6 <= 0n) throw new AccountingError(400, 'Return quantity must be greater than zero', 'RETURN_INVALID_QTY');
      const disposition = raw.disposition || 'restock';
      const originalInvoiceId = raw.originalInvoiceId ? Number(raw.originalInvoiceId) : null;
      if (disposition === 'restock' && originalInvoiceId == null) {
        throw new AccountingError(
          400,
          'Restocking a customer return requires the originalInvoiceId so FIFO cost can be traced.',
          'RETURN_ORIGINAL_INVOICE_REQUIRED'
        );
      }

      if (originalInvoiceId == null) {
        if (disposition === 'restock') {
          throw new AccountingError(
            400,
            'Restocking requires an original invoice or sales receipt so FIFO lot cost can be preserved.',
            'RESTOCK_ORIGINAL_INVOICE_REQUIRED'
          );
        }
        await recordReturnDisposition(tx, companyId, actor, {
          itemId,
          variantId: raw.variantId ?? null,
          quantityBase: formatDecimal6(qty6),
          disposition,
          sourceType: 'credit_memo',
          sourceId: cmId,
          originalSourceType: null,
          originalSourceId: null,
          conditionNotes: raw.conditionNotes ?? null,
        });
        continue;
      }

      const invRes = await tx.query<{ id: number; customer_id: number; is_sales_receipt: boolean }>(
        `SELECT id, customer_id, COALESCE(is_sales_receipt, FALSE) AS is_sales_receipt
           FROM invoices WHERE company_id = $1 AND id = $2`,
        [companyId, originalInvoiceId]
      );
      if (invRes.rows.length === 0) throw new AccountingError(404, 'Original invoice not found', 'RETURN_INVOICE_NOT_FOUND');
      if (Number(invRes.rows[0].customer_id) !== customerId) {
        throw new AccountingError(400, 'Original invoice belongs to a different customer', 'RETURN_INVOICE_CUSTOMER_MISMATCH');
      }

      const allocSrc = await tx.query<{ source_type: string }>(
        `SELECT source_type
           FROM inventory_lot_allocations
          WHERE company_id = $1 AND source_id = $2 AND item_id = $3
            AND source_type IN ('invoice','sales_receipt') AND qty_base < 0
          ORDER BY CASE source_type WHEN 'invoice' THEN 0 ELSE 1 END
          LIMIT 1`,
        [companyId, originalInvoiceId, itemId]
      );
      const originalSourceType =
        allocSrc.rows[0]?.source_type || (invRes.rows[0].is_sales_receipt ? 'sales_receipt' : 'invoice');

      const returnedRes = await tx.query<{ qty: string }>(
        `SELECT COALESCE(SUM(quantity), 0)::text AS qty
           FROM customer_return_dispositions
          WHERE company_id = $1
            AND original_source_type IN ('invoice','sales_receipt','pos_sale')
            AND original_source_id = $2
            AND item_id = $3`,
        [companyId, originalInvoiceId, itemId]
      );
      const alreadyReturned6 = parseDecimal6(returnedRes.rows[0]?.qty ?? '0');

      const soldRes = await tx.query<{
        qty: string;
        unit_cost: string;
        cogs_account_id: number | null;
        asset_account_id: number | null;
      }>(
        `SELECT COALESCE(SUM(-im.quantity_delta), 0)::text AS qty,
                COALESCE(MAX(im.unit_cost), 0)::text AS unit_cost,
                ii.cogs_account_id,
                ii.asset_account_id
           FROM inventory_movements im
           JOIN inventory_items ii ON ii.company_id = im.company_id AND ii.id = im.item_id
          WHERE im.company_id = $1 AND im.source_type IN ('invoice','sales_receipt','pos_sale')
            AND im.source_id = $2 AND im.item_id = $3
            AND im.quantity_delta < 0 AND im.movement_type = 'sale'
            AND im.reverses_movement_id IS NULL
          GROUP BY ii.cogs_account_id, ii.asset_account_id`,
        [companyId, originalInvoiceId, itemId]
      );
      let sold6 = parseDecimal6(soldRes.rows[0]?.qty ?? '0');
      let historicalUnitCost = soldRes.rows[0]?.unit_cost ?? null;
      let cogsAccountId = soldRes.rows[0]?.cogs_account_id ? Number(soldRes.rows[0].cogs_account_id) : ctx.cogs5000;
      let assetAccountId = soldRes.rows[0]?.asset_account_id ? Number(soldRes.rows[0].asset_account_id) : ctx.inventory1200;

      if (sold6 <= 0n) {
        const invLineRes = await tx.query<{
          qty: string;
          unit_cost: string;
          cogs_account_id: number | null;
          asset_account_id: number | null;
        }>(
          `SELECT COALESCE(SUM(il.quantity), 0)::text AS qty,
                  COALESCE(MAX(il.unit_cost), 0)::text AS unit_cost,
                  ii.cogs_account_id,
                  ii.asset_account_id
             FROM invoice_lines il
             JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
            WHERE il.company_id = $1 AND il.invoice_id = $2 AND il.item_id = $3
            GROUP BY ii.cogs_account_id, ii.asset_account_id`,
          [companyId, originalInvoiceId, itemId]
        );
        sold6 = parseDecimal6(invLineRes.rows[0]?.qty ?? '0');
        if (sold6 > 0n) {
          historicalUnitCost = invLineRes.rows[0]?.unit_cost ?? null;
          cogsAccountId = invLineRes.rows[0]?.cogs_account_id ? Number(invLineRes.rows[0].cogs_account_id) : ctx.cogs5000;
          assetAccountId = invLineRes.rows[0]?.asset_account_id ? Number(invLineRes.rows[0].asset_account_id) : ctx.inventory1200;
        }
      }

      if (sold6 <= 0n) {
        throw new AccountingError(400, `Item ${itemId} was not sold on invoice ${originalInvoiceId}`, 'RETURN_ITEM_NOT_SOLD');
      }
      if (qty6 > sold6 - alreadyReturned6) {
        throw new AccountingError(
          409,
          `Return exceeds the unreturned sold quantity (remaining: ${formatDecimal6(sold6 - alreadyReturned6)})`,
          'RETURN_EXCEEDS_SOLD_QTY'
        );
      }

      if (disposition !== 'restock') {
        await recordReturnDisposition(tx, companyId, actor, {
          itemId,
          variantId: raw.variantId ?? null,
          quantityBase: formatDecimal6(qty6),
          disposition,
          sourceType: 'credit_memo',
          sourceId: cmId,
          originalSourceType,
          originalSourceId: originalInvoiceId,
          conditionNotes: raw.conditionNotes ?? null,
          unitCostBase: historicalUnitCost,
        });
        continue;
      }

      const restocked = await restockReturnedGoods(tx, companyId, actor, {
        itemId,
        quantityBase: formatDecimal6(qty6),
        variantId: raw.variantId ?? null,
        sourceType: 'credit_memo',
        sourceId: cmId,
        originalSourceType,
        originalSourceId: originalInvoiceId,
        fallbackUnitCostBase: historicalUnitCost,
        conditionNotes: raw.conditionNotes ?? null,
      });
      const key = `${assetAccountId}:${cogsAccountId}`;
      const prev = restockPairs.get(key) ?? { assetAccountId, cogsAccountId, amount4: 0n };
      prev.amount4 += parseDecimal4(restocked.totalCost);
      restockPairs.set(key, prev);
    }
  }

  const jeLines: JournalLineInput[] = [];
  for (const [acctId, amt4] of revReversalByAcct.entries()) {
    jeLines.push({
      accountId: acctId,
      debit: formatDecimal4(amt4),
      credit: '0.0000',
      description: `Sales Credit Reversal — ${creditNumber}`,
      partyType: 'customer',
      partyId: customerId,
    });
  }
  if (tax4 > 0n) {
    jeLines.push({
      accountId: ctx.salesTax2200,
      debit: formatDecimal4(tax4),
      credit: '0.0000',
      description: `Sales Tax Credit — ${creditNumber}`,
    });
  }
  for (const { assetAccountId, cogsAccountId, amount4: value4 } of restockPairs.values()) {
    if (value4 <= 0n) continue;
    jeLines.push({
      accountId: assetAccountId,
      debit: formatDecimal4(value4),
      credit: '0.0000',
      description: `Returned goods to inventory — ${creditNumber}`,
    });
    jeLines.push({
      accountId: cogsAccountId,
      debit: '0.0000',
      credit: formatDecimal4(value4),
      description: `Original FIFO cost of returned goods — ${creditNumber}`,
    });
  }
  jeLines.push({
    accountId: ctx.ar1100,
    debit: '0.0000',
    credit: formatDecimal4(total4),
    description: `AR Credit Memo — ${creditNumber}`,
    partyType: 'customer',
    partyId: customerId,
  });

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate: creditDate,
    description: `Credit Memo ${creditNumber} — ${customer.company_name}`,
    reference: creditNumber,
    sourceType: 'credit_memo',
    sourceId: cmId,
    idempotencyKey: `cm-je-${companyId}-${cmId}`,
    lines: jeLines,
  });

  await tx.query(`UPDATE credit_memos SET journal_txn_id = $3 WHERE company_id = $1 AND id = $2`, [
    companyId,
    cmId,
    postedJe.transaction.id,
  ]);
  await tx.query(
    `UPDATE customer_return_dispositions
        SET journal_txn_id = $3
      WHERE company_id = $1 AND source_type = 'credit_memo' AND source_id = $2`,
    [companyId, cmId, postedJe.transaction.id]
  );
  await recalculateCustomerBalance(tx, companyId, customerId);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CREDIT_MEMO_POSTED',
    tableName: 'credit_memos',
    recordId: cmId,
    newValues: { creditNumber, customerId, total: formatDecimal4(total4), journalTxnId: postedJe.transaction.id },
  });

  const list = await listCreditMemos(tx, companyId, customerId);
  const created = list.find(c => c.id === cmId)!;
  await saveRouteIdempotency(
    tx,
    companyId,
    'credit_memo_create',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    { creditMemo: created },
    actor.userId
  );
  return { creditMemo: created, idempotentReplay: false };
}

export async function applyCreditMemoToInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  creditMemoId: number,
  input: { invoiceId: number; amount: string | number; appliedDate?: string }
) {
  const cmRes = await tx.query<{
    id: number;
    credit_number: string;
    customer_id: number;
    status: string;
    remaining_credit: string;
  }>(
    `SELECT id, credit_number, customer_id, status, remaining_credit::text
       FROM credit_memos WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, creditMemoId]
  );
  if (cmRes.rows.length === 0) throw new AccountingError(404, 'Credit memo not found');
  const cm = cmRes.rows[0];
  if (cm.status === 'voided') throw new AccountingError(409, 'Voided credit memo cannot be applied');

  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    customer_id: number;
    status: string;
    subtotal: string;
    total: string;
    amount_paid: string;
    balance_due: string;
    due_date: string;
    currency_code: string;
    exchange_rate: string;
    foreign_balance_due: string;
  }>(
    `SELECT id, invoice_number, customer_id, status, subtotal::text, total::text, amount_paid::text, balance_due::text,
            due_date::text, currency_code, exchange_rate::text, foreign_balance_due::text
       FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(input.invoiceId)]
  );
  if (invRes.rows.length === 0) throw new AccountingError(404, 'Invoice not found');
  const inv = invRes.rows[0];
  if (Number(inv.customer_id) !== Number(cm.customer_id)) {
    throw new AccountingError(400, 'Credit memo and invoice must belong to the same customer');
  }
  if (inv.status === 'voided') throw new AccountingError(409, 'Cannot apply credit to voided invoice');

  const apply4 = parseDecimal4(input.amount);
  const rem4 = parseDecimal4(cm.remaining_credit);
  const invBal4 = parseDecimal4(inv.balance_due);
  if (apply4 <= 0n || apply4 > rem4 || apply4 > invBal4) {
    throw new AccountingError(
      400,
      `Application amount must be between 0.01 and min(remaining credit ${formatDecimal2(rem4)}, balance due ${formatDecimal2(invBal4)})`
    );
  }

  const appliedDate = input.appliedDate ? assertIsoDate(input.appliedDate, 'appliedDate') : todayIsoDate();

  // Include active application count in key so reversing then reapplying works cleanly
  const priorAppCntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM credit_applications WHERE company_id = $1 AND credit_memo_id = $2`,
    [companyId, creditMemoId]
  );
  const idemKey = `apply-cm-${creditMemoId}-inv-${inv.id}-amt-${formatDecimal4(apply4)}-n-${priorAppCntRes.rows[0]?.cnt ?? 0}`;
  const idem = await checkRouteIdempotency<any>(tx, companyId, 'credit_memo_apply', idemKey, {
    creditMemoId,
    invoiceId: inv.id,
    amount: formatDecimal4(apply4),
    appliedDate,
  });
  if (idem.hit) {
    return idem.response;
  }

  await tx.query(
    `INSERT INTO credit_applications (company_id, credit_memo_id, invoice_id, amount, applied_date, status)
     VALUES ($1, $2, $3, $4::NUMERIC(19,4), $5::DATE, 'applied')`,
    [companyId, creditMemoId, inv.id, formatDecimal4(apply4), appliedDate]
  );

  const nextRem4 = rem4 - apply4;
  await tx.query(
    `UPDATE credit_memos
        SET remaining_credit = $3::NUMERIC(19,4),
            foreign_remaining_credit = CASE
              WHEN exchange_rate = 1 OR exchange_rate IS NULL THEN $3::NUMERIC(19,4)
              ELSE ROUND($3::NUMERIC(19,4) / exchange_rate, 4)
            END,
            status = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, creditMemoId, formatDecimal4(nextRem4), nextRem4 === 0n ? 'applied' : 'open']
  );

  const nextInvPaid4 = parseDecimal4(inv.amount_paid) + apply4;
  const nextInvBal4 = parseDecimal4(inv.total) - nextInvPaid4;
  const { roundingMode: cmRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const invRate6 = parseDecimal6(inv.exchange_rate || '1');
  const nextForeignBal4 =
    nextInvBal4 === 0n
      ? 0n
      : invRate6 === 1000000n
      ? nextInvBal4
      : divRoundBigInt(nextInvBal4 * 1000000n, invRate6 > 0n ? invRate6 : 1000000n, cmRoundingMode);
  const todayIso = todayIsoDate();
  const nextInvStatus =
    inv.status === 'disputed' || inv.status === 'written_off'
      ? inv.status
      : nextInvBal4 === 0n
        ? 'paid'
        : inv.due_date < todayIso
          ? 'overdue'
          : 'partial';
  await tx.query(
    `UPDATE invoices
        SET amount_paid = $3::NUMERIC(19,4),
            balance_due = $4::NUMERIC(19,4),
            foreign_balance_due = $5::NUMERIC(19,4),
            status = $6
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      inv.id,
      formatDecimal4(nextInvPaid4),
      formatDecimal4(nextInvBal4),
      formatDecimal4(nextForeignBal4),
      nextInvStatus,
    ]
  );

  await recalculateCustomerBalance(tx, companyId, Number(cm.customer_id));
  await reverseContributionForCreditApplication(tx, companyId, actor, {
    invoiceId: inv.id,
    invoiceNumber: inv.invoice_number,
    invoiceSubtotal4: parseDecimal4(inv.subtotal),
    invoiceTotal4: parseDecimal4(inv.total),
    creditMemoId,
    creditNumber: cm.credit_number,
    appliedAmount4: apply4,
    appliedDate,
  });
  if (nextInvBal4 === 0n) {
    await tryQualifyAndAwardInvoiceReferral(tx, companyId, actor, inv.id);
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CREDIT_MEMO_APPLIED',
    tableName: 'credit_applications',
    recordId: creditMemoId,
    newValues: { invoiceId: inv.id, invoiceNumber: inv.invoice_number, amount: formatDecimal4(apply4) },
  });

  const list = await listCreditMemos(tx, companyId, Number(cm.customer_id));
  const result = list.find(c => c.id === creditMemoId)!;
  await saveRouteIdempotency(
    tx, companyId, 'credit_memo_apply', idemKey, idem.payloadHash, 200, result, actor.userId
  );
  return result;
}

export async function reverseCreditMemoApplication(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  creditMemoId: number,
  input: {
    applicationId?: number;
    invoiceId?: number;
    amount?: string | number | null;
    reason?: string | null;
  }
) {
  const cmRes = await tx.query<{
    id: number;
    credit_number: string;
    customer_id: number;
    status: string;
    total: string;
    remaining_credit: string;
  }>(
    `SELECT id, credit_number, customer_id, status, total::text, remaining_credit::text
       FROM credit_memos WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, creditMemoId]
  );
  if (cmRes.rows.length === 0) throw new AccountingError(404, 'Credit memo not found', 'CREDIT_MEMO_NOT_FOUND');
  const cm = cmRes.rows[0];
  if (cm.status === 'voided') {
    throw new AccountingError(409, 'Voided credit memo applications cannot be reversed', 'ALREADY_VOIDED');
  }

  let appRes;
  if (input.applicationId) {
    appRes = await tx.query<any>(
      `SELECT id, invoice_id, amount::text, status
         FROM credit_applications
        WHERE company_id = $1 AND credit_memo_id = $2 AND id = $3 AND status = 'applied'
        FOR UPDATE`,
      [companyId, creditMemoId, Number(input.applicationId)]
    );
  } else if (input.invoiceId) {
    appRes = await tx.query<any>(
      `SELECT id, invoice_id, amount::text, status
         FROM credit_applications
        WHERE company_id = $1 AND credit_memo_id = $2 AND invoice_id = $3 AND status = 'applied'
        ORDER BY id DESC
        FOR UPDATE`,
      [companyId, creditMemoId, Number(input.invoiceId)]
    );
  } else {
    throw new AccountingError(400, 'applicationId or invoiceId is required to reverse a credit application', 'MISSING_TARGET');
  }

  if (appRes.rows.length === 0) {
    throw new AccountingError(404, 'No active credit application found to reverse', 'CREDIT_APPLICATION_NOT_FOUND');
  }

  const totalAppliedOnMatch4 = appRes.rows.reduce((s: bigint, r: any) => s + parseDecimal4(r.amount), 0n);
  const requestedRev4 =
    input.amount !== undefined && input.amount !== null && input.amount !== ''
      ? parseDecimal4(input.amount)
      : input.applicationId
        ? parseDecimal4(appRes.rows[0].amount)
        : totalAppliedOnMatch4;

  if (requestedRev4 <= 0n || requestedRev4 > totalAppliedOnMatch4) {
    throw new AccountingError(
      400,
      `Reversal amount must be between 0.01 and ${formatDecimal2(totalAppliedOnMatch4)}`,
      'INVALID_REVERSAL_AMOUNT'
    );
  }

  let remainingToUnapply4 = requestedRev4;
  let actualReversed4 = 0n;
  const affectedInvoices: Array<{ invoiceId: number; reversedAmount: string; nextBalanceDue: string; nextStatus: string }> = [];

  for (const appRow of appRes.rows) {
    if (remainingToUnapply4 <= 0n) break;
    const appAmt4 = parseDecimal4(appRow.amount);
    const reverseNow4 = remainingToUnapply4 >= appAmt4 ? appAmt4 : remainingToUnapply4;
    const leftoverApp4 = appAmt4 - reverseNow4;
    const invId = Number(appRow.invoice_id);

    const invRes = await tx.query<{
      id: number;
      total: string;
      amount_paid: string;
      status: string;
      due_date: string;
      exchange_rate: string;
      foreign_total: string;
    }>(
      `SELECT id, total::text, amount_paid::text, status, due_date::text, exchange_rate::text, foreign_total::text
         FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, invId]
    );
    if (invRes.rows.length === 0) {
      throw new AccountingError(404, `Linked invoice ${invId} not found`, 'INVOICE_NOT_FOUND');
    }
    const inv = invRes.rows[0];
    if (inv.status === 'voided') {
      throw new AccountingError(409, 'Cannot adjust a voided invoice during credit reversal', 'INVOICE_VOIDED');
    }

    if (leftoverApp4 === 0n) {
      await tx.query(
        `UPDATE credit_applications
            SET status = 'reversed',
                reversed_at = NOW(),
                reversed_by = $3,
                reversal_reason = $4
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(appRow.id), actor.userId, input.reason?.trim() || 'Reversed credit application']
      );
    } else {
      await tx.query(
        `UPDATE credit_applications SET amount = $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
        [companyId, Number(appRow.id), formatDecimal4(leftoverApp4)]
      );
    }

    const total4 = parseDecimal4(inv.total);
    const curPaid4 = parseDecimal4(inv.amount_paid);
    const nextPaid4 = curPaid4 >= reverseNow4 ? curPaid4 - reverseNow4 : 0n;
    const nextBal4 = total4 - nextPaid4;
    const { roundingMode: revCmRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
    const invRate6 = parseDecimal6(inv.exchange_rate || '1');
    const nextForeignBal4 =
      nextBal4 === 0n
        ? 0n
        : invRate6 === 1000000n || total4 === parseDecimal4(inv.foreign_total)
        ? nextBal4
        : divRoundBigInt(nextBal4 * 1000000n, invRate6 > 0n ? invRate6 : 1000000n, revCmRoundingMode);
    const todayIso = todayIsoDate();
    const nextInvStatus =
      inv.status === 'disputed' || inv.status === 'written_off'
        ? inv.status
        : nextBal4 === 0n
          ? 'paid'
          : inv.due_date < todayIso
            ? 'overdue'
            : nextPaid4 === 0n
              ? 'sent'
              : 'partial';

    await tx.query(
      `UPDATE invoices
          SET amount_paid = $3::NUMERIC(19,4),
              balance_due = $4::NUMERIC(19,4),
              foreign_balance_due = $5::NUMERIC(19,4),
              status = $6
        WHERE company_id = $1 AND id = $2`,
      [companyId, invId, formatDecimal4(nextPaid4), formatDecimal4(nextBal4), formatDecimal4(nextForeignBal4), nextInvStatus]
    );

    affectedInvoices.push({
      invoiceId: invId,
      reversedAmount: formatDecimal4(reverseNow4),
      nextBalanceDue: formatDecimal4(nextBal4),
      nextStatus: nextInvStatus,
    });
    actualReversed4 += reverseNow4;
    remainingToUnapply4 -= reverseNow4;
  }

  const totalCm4 = parseDecimal4(cm.total);
  const nextRemaining4 = parseDecimal4(cm.remaining_credit) + actualReversed4;
  const clampedRemaining4 = nextRemaining4 > totalCm4 ? totalCm4 : nextRemaining4;
  await tx.query(
    `UPDATE credit_memos
        SET remaining_credit = $3::NUMERIC(19,4),
            foreign_remaining_credit = CASE
              WHEN exchange_rate = 1 OR exchange_rate IS NULL THEN $3::NUMERIC(19,4)
              ELSE ROUND($3::NUMERIC(19,4) / exchange_rate, 4)
            END,
            status = CASE WHEN $3::NUMERIC(19,4) > 0 THEN 'open' ELSE 'applied' END
      WHERE company_id = $1 AND id = $2`,
    [companyId, creditMemoId, formatDecimal4(clampedRemaining4)]
  );

  await recalculateCustomerBalance(tx, companyId, Number(cm.customer_id));

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CREDIT_MEMO_APPLICATION_REVERSED',
    tableName: 'credit_applications',
    recordId: creditMemoId,
    oldValues: { remainingCredit: cm.remaining_credit, status: cm.status },
    newValues: {
      creditNumber: cm.credit_number,
      reversedAmount: formatDecimal4(actualReversed4),
      nextRemainingCredit: formatDecimal4(clampedRemaining4),
      reason: input.reason?.trim() || null,
      affectedInvoices,
    },
  });

  const list = await listCreditMemos(tx, companyId, Number(cm.customer_id));
  return {
    creditMemo: list.find(c => c.id === creditMemoId)!,
    reversedAmount: toMoneyNumber(actualReversed4),
    affectedInvoices,
  };
}

export async function voidCreditMemo(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  creditMemoId: number,
  reason?: string
) {
  const cmRes = await tx.query<{
    id: number;
    credit_number: string;
    customer_id: number;
    status: string;
    total: string;
    remaining_credit: string;
    journal_txn_id: number | null;
  }>(
    `SELECT id, credit_number, customer_id, status, total::text, remaining_credit::text, journal_txn_id
       FROM credit_memos WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, creditMemoId]
  );
  if (cmRes.rows.length === 0) throw new AccountingError(404, 'Credit memo not found');
  const cm = cmRes.rows[0];
  if (cm.status === 'voided') throw new AccountingError(409, 'Credit memo is already voided');
  const activeAppsRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM credit_applications
      WHERE company_id = $1 AND credit_memo_id = $2 AND COALESCE(status, 'applied') = 'applied'`,
    [companyId, creditMemoId]
  );
  if (Number(activeAppsRes.rows[0]?.cnt ?? 0) > 0 || parseDecimal4(cm.remaining_credit) !== parseDecimal4(cm.total)) {
    throw new AccountingError(
      409,
      'Cannot void a credit memo that has applied amounts on invoices. Reverse its applications first.',
      'CREDIT_MEMO_HAS_APPLICATIONS'
    );
  }

  let reversalJournalId: number | null = null;
  if (cm.journal_txn_id) {
    const rev = await reverseJournalEntry(tx, companyId, actor, Number(cm.journal_txn_id), {
      reason: reason || `Void credit memo ${cm.credit_number}`,
      idempotencyKey: `void-cm-${cm.journal_txn_id}`,
    });
    reversalJournalId = rev.reversal.id;
  }

  // Reverse any restocked quantities and controlled return lots created by this credit memo.
  const restockDisps = await tx.query<{
    id: number;
    item_id: number;
    variant_id: number | null;
    quantity: string;
    lot_id: number | null;
    unit_cost_base: string;
  }>(
    `SELECT id, item_id, variant_id, quantity::text, lot_id, unit_cost_base::text
       FROM customer_return_dispositions
      WHERE company_id = $1 AND source_type = 'credit_memo' AND source_id = $2 AND disposition = 'restock'
      FOR UPDATE`,
    [companyId, creditMemoId]
  );
  if (restockDisps.rows.length > 0) {
    await reverseReceiptLotsForSource(tx, companyId, actor, {
      sourceType: 'credit_memo',
      sourceId: creditMemoId,
    });
    for (const d of restockDisps.rows) {
      const qty6 = parseDecimal6(d.quantity);
      if (d.lot_id) {
        const lotChk = await tx.query<{ source_type: string; lot_status: string; remaining_qty_base: string }>(
          `SELECT source_type, lot_status, remaining_qty_base::text
             FROM inventory_lots WHERE company_id = $1 AND id = $2 FOR UPDATE`,
          [companyId, Number(d.lot_id)]
        );
        const lot = lotChk.rows[0];
        if (lot && lot.source_type !== 'credit_memo') {
          const rem6 = parseDecimal6(lot.remaining_qty_base);
          if (rem6 < qty6) {
            throw new AccountingError(
              409,
              `Cannot void credit memo ${cm.credit_number}: restocked stock has already been consumed`,
              'LOT_ALREADY_CONSUMED'
            );
          }
          await allocateFifoForIssue(tx, companyId, actor, {
            itemId: Number(d.item_id),
            quantityBase: formatDecimal6(qty6),
            sourceType: 'credit_memo_void',
            sourceId: creditMemoId,
            manualAllocations: [{ lotId: Number(d.lot_id), qty: formatDecimal6(qty6) }],
            overrideReason: `Void credit memo ${cm.credit_number}`,
          });
        }
      }
      const itRes = await tx.query<{ on_hand: string; avg_cost: string }>(
        `SELECT on_hand::text, avg_cost::text FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, Number(d.item_id)]
      );
      if (itRes.rows.length > 0) {
        const cur6 = parseDecimal6(itRes.rows[0].on_hand);
        const next6 = cur6 >= qty6 ? cur6 - qty6 : 0n;
        await tx.query(
          `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
          [companyId, Number(d.item_id), formatDecimal6(next6)]
        );
        if (d.variant_id) {
          await tx.query(
            `UPDATE item_variants SET on_hand = GREATEST(0, on_hand - $4::NUMERIC(19,6))
              WHERE company_id = $1 AND id = $2 AND item_id = $3`,
            [companyId, Number(d.variant_id), Number(d.item_id), formatDecimal6(qty6)]
          );
        }
        await tx.query(
          `INSERT INTO inventory_movements (
             company_id, item_id, variant_id, movement_type, quantity_delta, unit_cost,
             balance_qty, balance_avg_cost, source_type, source_id
           ) VALUES ($1, $2, $3, 'void', $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,6), $7::NUMERIC(19,6), 'credit_memo_void', $8)`,
          [
            companyId,
            Number(d.item_id),
            d.variant_id ? Number(d.variant_id) : null,
            formatDecimal6(-qty6),
            d.unit_cost_base,
            formatDecimal6(next6),
            itRes.rows[0].avg_cost,
            creditMemoId,
          ]
        );
      }
    }
    await tx.query(
      `DELETE FROM customer_return_dispositions
        WHERE company_id = $1 AND source_type = 'credit_memo' AND source_id = $2`,
      [companyId, creditMemoId]
    );
  }

  // F3 fix: zero remaining_credit so voided credit memos cannot be re-applied or skew customer balance.
  await tx.query(`UPDATE credit_memos SET status = 'voided', remaining_credit = 0 WHERE company_id = $1 AND id = $2`, [
    companyId,
    creditMemoId,
  ]);
  await recalculateCustomerBalance(tx, companyId, Number(cm.customer_id));

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CREDIT_MEMO_VOIDED',
    tableName: 'credit_memos',
    recordId: creditMemoId,
    newValues: { status: 'voided', reason: reason || null, reversalJournalId },
  });

  const list = await listCreditMemos(tx, companyId, Number(cm.customer_id));
  return { creditMemo: list.find(c => c.id === creditMemoId)!, reversalJournalId };
}

// ============================================================================
// ESTIMATES / QUOTATIONS
// ============================================================================

export async function listEstimates(tx: Transaction, companyId: number, includeCosts: boolean) {
  // Lazily expire overdue estimates so the status is accurate without a scheduler.
  await tx.query(
    `UPDATE estimates
        SET status = 'expired', updated_at = NOW()
      WHERE company_id = $1
        AND status IN ('pending', 'accepted')
        AND expiry_date IS NOT NULL
        AND expiry_date < CURRENT_DATE`,
    [companyId]
  );
  const hdrs = await tx.query<{
    id: number;
    estimate_number: string;
    customer_id: number;
    customer_name: string;
    estimate_date: string;
    expiry_date: string | null;
    status: string;
    subtotal: string;
    gross_subtotal: string;
    discount_type: string | null;
    discount_value: string | null;
    discount_amount: string;
    other_charges: string;
    tax_rate: string;
    tax_amount: string;
    total: string;
    total_cost: string;
    notes: string | null;
    branch_id: number | null;
    branch_name: string | null;
    branch_code: string | null;
    parent_school_name: string | null;
    department_code: string | null;
  }>(
    `SELECT e.id, e.estimate_number, e.customer_id, e.branch_id,
            c.company_name AS customer_name, c.department_code,
            p.company_name AS parent_school_name,
            cb.branch_name, cb.branch_code,
            e.estimate_date::text, e.expiry_date::text, e.status, e.subtotal::text,
            COALESCE(e.gross_subtotal, e.subtotal)::text AS gross_subtotal,
            e.discount_type, e.discount_value::text,
            COALESCE(e.discount_amount, 0)::text AS discount_amount,
            COALESCE(e.other_charges, 0)::text AS other_charges,
            e.tax_rate::text, e.tax_amount::text, e.total::text, e.total_cost::text, e.notes
       FROM estimates e
       JOIN customers c ON c.company_id = e.company_id AND c.id = e.customer_id
       LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customer_branches cb ON cb.company_id = e.company_id AND cb.id = e.branch_id
      WHERE e.company_id = $1
      ORDER BY e.id DESC`,
    [companyId]
  );

  const ids = hdrs.rows.map(r => Number(r.id));
  const linesByEst = new Map<number, any[]>();
  if (ids.length > 0) {
    const lRes = await tx.query<any>(
      `SELECT estimate_id, line_order, item_id, variant_id, description,
              quantity::text, unit_cost::text, rate::text, amount::text, taxable
         FROM estimate_lines
        WHERE company_id = $1 AND estimate_id = ANY($2::BIGINT[])
        ORDER BY estimate_id ASC, line_order ASC`,
      [companyId, ids]
    );
    for (const l of lRes.rows) {
      const eid = Number(l.estimate_id);
      const arr = linesByEst.get(eid) ?? [];
      const row: any = {
        lineOrder: Number(l.line_order),
        itemId: l.item_id !== null ? Number(l.item_id) : null,
        variantId: l.variant_id !== null ? Number(l.variant_id) : null,
        description: l.description,
        quantity: Number(l.quantity),
        rate: toMoneyNumber(parseDecimal4(l.rate)),
        amount: toMoneyNumber(parseDecimal4(l.amount)),
        taxable: Boolean(l.taxable),
      };
      if (includeCosts) {
        row.unitCost = Number(l.unit_cost);
      }
      arr.push(row);
      linesByEst.set(eid, arr);
    }
  }

  return hdrs.rows.map(row => {
    const base: any = {
      id: Number(row.id),
      estimateNumber: row.estimate_number,
      customerId: Number(row.customer_id),
      customerName: row.customer_name,
      parentSchoolName: row.parent_school_name || null,
      departmentCode: row.department_code || null,
      branchId: row.branch_id !== null ? Number(row.branch_id) : null,
      branchName: row.branch_name || extractBranchNameFromNotes(row.notes) || null,
      branchCode: row.branch_code || null,
      estimateDate: row.estimate_date,
      expiryDate: row.expiry_date,
      status: row.status,
      subtotal: row.subtotal,
      subtotalNum: toMoneyNumber(parseDecimal4(row.subtotal)),
      grossSubtotal: row.gross_subtotal,
      grossSubtotalNum: toMoneyNumber(parseDecimal4(row.gross_subtotal)),
      discountType: (row.discount_type as 'amount' | 'percent' | null) ?? null,
      discountValue: row.discount_value !== null && row.discount_value !== undefined ? Number(row.discount_value) : null,
      discountAmount: row.discount_amount,
      discountAmountNum: toMoneyNumber(parseDecimal4(row.discount_amount)),
      otherCharges: row.other_charges,
      otherChargesNum: toMoneyNumber(parseDecimal4(row.other_charges)),
      taxRate: Number(row.tax_rate),
      taxAmount: row.tax_amount,
      total: row.total,
      totalNum: toMoneyNumber(parseDecimal4(row.total)),
      notes: row.notes,
      lines: linesByEst.get(Number(row.id)) ?? [],
    };
    if (!includeCosts) return base;
    const profit4 = parseDecimal4(row.subtotal) - parseDecimal4(row.total_cost);
    return {
      ...base,
      totalCost: row.total_cost,
      totalCostNum: toMoneyNumber(parseDecimal4(row.total_cost)),
      estimatedProfit: formatDecimal4(profit4),
      estimatedProfitNum: toMoneyNumber(profit4),
    };
  });
}

export async function createEstimate(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    branchId?: number | null;
    estimateDate?: string;
    expiryDate?: string;
    currencyCode?: string | null;
    exchangeRate?: string | number | null;
    taxRate?: string | number;
    notes?: string | null;
    discountType?: 'amount' | 'percent' | null;
    discountValue?: string | number | null;
    discountAmount?: string | number | null;
    otherCharges?: string | number | null;
    lines: InvoiceLineInput[];
  }
) {
  const customerId = Number(input.customerId);
  const cust = await tx.query<{ id: number }>(
    `SELECT id FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (cust.rows.length === 0) throw new AccountingError(404, 'Customer not found');
  let resolvedBranchId = await resolveCustomerBranchId(tx, companyId, customerId, input.branchId);
  if (resolvedBranchId == null) {
    const noteBranch = extractBranchNameFromNotes(input.notes);
    if (noteBranch) {
      const bRes = await tx.query<{ id: number }>(
        `SELECT id FROM customer_branches WHERE company_id = $1 AND customer_id = $2 AND LOWER(branch_name) = LOWER($3) LIMIT 1`,
        [companyId, customerId, noteBranch]
      );
      if (bRes.rows.length > 0) resolvedBranchId = Number(bRes.rows[0].id);
    }
  }

  const estimateDate = input.estimateDate ? assertIsoDate(input.estimateDate, 'estimateDate') : todayIsoDate();
  let quoteValidityDays = 30;
  if (!input.expiryDate) {
    try {
      const { settings } = await readMasterSettingsBundle(tx, companyId);
      quoteValidityDays = settings.documentNumbering.quoteValidityDays || 30;
    } catch {
      quoteValidityDays = 30;
    }
  }
  const expiryDate = input.expiryDate
    ? assertIsoDate(input.expiryDate, 'expiryDate')
    : addDaysToIso(estimateDate, quoteValidityDays);
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new AccountingError(400, 'At least one estimate line is required');
  }

  const { roundingMode: estRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  let totalCost4 = 0n;
  const prepared: Array<any> = [];

  for (let i = 0; i < input.lines.length; i++) {
    const raw = input.lines[i];
    const qty6 = parseDecimal6(raw.quantity);
    const rate4 = parseDecimal4(raw.rate);
    const amount4 = multiplyQty6ByRate4(qty6, rate4, estRoundingMode);
    const unitCost6 = parseDecimal6(raw.unitCost ?? 0);
    const lineCost4 = divRoundBigInt(qty6 * unitCost6, 100000000n, estRoundingMode);

    totalCost4 += lineCost4;

    prepared.push({
      itemId: raw.itemId ? Number(raw.itemId) : null,
      variantId: raw.variantId ? Number(raw.variantId) : null,
      description: String(raw.description || '').trim() || 'Quoted item',
      quantity6: qty6,
      unitCost6,
      rate4,
      amount4,
      foreignAmount4: amount4,
      taxable: Boolean(raw.taxable),
    });
  }

  const taxRate6 = parseDecimal6(input.taxRate ?? 0);
  const calc = computeDocumentDiscountsAndTotals({
    lines: prepared,
    discountType: input.discountType,
    discountValue: input.discountValue,
    discountAmount: input.discountAmount,
    otherCharges: input.otherCharges,
    isTaxExempt: false,
    taxRatePct6: taxRate6,
    roundingMode: estRoundingMode,
  });
  const subtotal4 = calc.netSubtotal4;
  const tax4 = calc.tax4;
  const total4 = calc.total4;
  const estNum = await generateNextDocNumber(tx, companyId, 'estimates', 'estimate_number', 'EST');
  const compBaseRes = await tx.query<{ base_currency: string }>(
    `SELECT base_currency FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const custCurrRes = await tx.query<{ currency_code: string }>(
    `SELECT currency_code FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  const baseCurrency = String(compBaseRes.rows[0]?.base_currency || 'MWK').trim().toUpperCase();
  const requestedCurr = String(input.currencyCode || custCurrRes.rows[0]?.currency_code || baseCurrency).trim().toUpperCase();
  const estFx = await resolveExchangeRate6(tx, companyId, requestedCurr, baseCurrency, estimateDate, input.exchangeRate);

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO estimates (
       company_id, estimate_number, customer_id, branch_id, estimate_date, expiry_date,
       status, currency_code, exchange_rate,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       subtotal, tax_rate, tax_amount, total, total_cost, notes
     ) VALUES (
       $1, $2, $3, $4, $5::DATE, $6::DATE, 'pending', $18, $19::NUMERIC(19,6),
       $7::NUMERIC(19,4), $8, $9::NUMERIC(19,4), $10::NUMERIC(19,4), $11::NUMERIC(19,4),
       $12::NUMERIC(19,4), $13::NUMERIC(9,6), $14::NUMERIC(19,4), $15::NUMERIC(19,4), $16::NUMERIC(19,4), $17
     ) RETURNING id`,
    [
      companyId,
      estNum,
      customerId,
      resolvedBranchId,
      estimateDate,
      expiryDate,
      formatDecimal4(calc.grossSubtotal4),
      calc.discountType,
      calc.discountValue4 !== null ? formatDecimal4(calc.discountValue4) : null,
      formatDecimal4(calc.discount4),
      formatDecimal4(calc.otherCharges4),
      formatDecimal4(subtotal4),
      formatDecimal6(taxRate6),
      formatDecimal4(tax4),
      formatDecimal4(total4),
      formatDecimal4(totalCost4),
      input.notes?.trim() || null,
      estFx.currencyCode,
      estFx.rateStr,
    ]
  );
  const estId = Number(ins.rows[0].id);

  for (let i = 0; i < prepared.length; i++) {
    const l = prepared[i];
    await tx.query(
      `INSERT INTO estimate_lines (
         company_id, estimate_id, line_order, item_id, variant_id, description,
         quantity, unit_cost, rate, amount, taxable
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::NUMERIC(19,6), $8::NUMERIC(19,6), $9::NUMERIC(19,4), $10::NUMERIC(19,4), $11)`,
      [
        companyId,
        estId,
        i + 1,
        l.itemId,
        l.variantId,
        l.description,
        formatDecimal6(l.quantity6),
        formatDecimal6(l.unitCost6),
        formatDecimal4(l.rate4),
        formatDecimal4(l.amount4),
        l.taxable,
      ]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ESTIMATE_CREATED',
    tableName: 'estimates',
    recordId: estId,
    newValues: { estimateNumber: estNum, customerId, total: formatDecimal4(total4) },
  });

  const all = await listEstimates(tx, companyId, true);
  return all.find(e => e.id === estId)!;
}

export async function approveEstimate(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  estimateId: number,
  note?: string
) {
  const res = await tx.query<{ id: number; estimate_number: string; status: string }>(
    `SELECT id, estimate_number, status FROM estimates WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, estimateId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Estimate not found', 'ESTIMATE_NOT_FOUND');
  const est = res.rows[0];
  if (est.status === 'accepted') {
    const all = await listEstimates(tx, companyId, true);
    return all.find(e => e.id === estimateId)!;
  }
  if (est.status !== 'pending') {
    throw new AccountingError(
      409,
      `Estimate ${est.estimate_number} in status "${est.status}" cannot be approved`,
      'INVALID_ESTIMATE_TRANSITION'
    );
  }
  await tx.query(
    `UPDATE estimates SET status = 'accepted', decided_at = NOW() WHERE company_id = $1 AND id = $2`,
    [companyId, estimateId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ESTIMATE_APPROVED',
    tableName: 'estimates',
    recordId: estimateId,
    oldValues: { status: est.status },
    newValues: { status: 'accepted', note: note || null },
  });
  const all = await listEstimates(tx, companyId, true);
  return all.find(e => e.id === estimateId)!;
}

export async function rejectEstimate(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  estimateId: number,
  reason?: string
) {
  const res = await tx.query<{ id: number; estimate_number: string; status: string }>(
    `SELECT id, estimate_number, status FROM estimates WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, estimateId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Estimate not found', 'ESTIMATE_NOT_FOUND');
  const est = res.rows[0];
  if (est.status !== 'pending') {
    throw new AccountingError(
      409,
      `Estimate ${est.estimate_number} in status "${est.status}" cannot be rejected`,
      'INVALID_ESTIMATE_TRANSITION'
    );
  }
  await tx.query(
    `UPDATE estimates SET status = 'rejected', decided_at = NOW() WHERE company_id = $1 AND id = $2`,
    [companyId, estimateId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ESTIMATE_REJECTED',
    tableName: 'estimates',
    recordId: estimateId,
    oldValues: { status: est.status },
    newValues: { status: 'rejected', reason: reason || null },
  });
  const all = await listEstimates(tx, companyId, true);
  return all.find(e => e.id === estimateId)!;
}

export async function convertEstimateToInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  estimateId: number,
  options: { allowLegacy?: boolean } = {}
) {
  const allowLegacy = options.allowLegacy === true || process.env.LEGACY_ESTIMATE_INVOICE_CONVERSION === 'true';
  if (!allowLegacy) {
    throw new AccountingError(
      409,
      'Direct estimate-to-invoice conversion is disabled. Convert the estimate to a Sales Order instead.',
      'ESTIMATE_CONVERSION_REQUIRES_SALES_ORDER'
    );
  }
  const estRes = await tx.query<{
    id: number;
    estimate_number: string;
    customer_id: number;
    branch_id: number | null;
    status: string;
    discount_type: string | null;
    discount_value: string | null;
    discount_amount: string;
    other_charges: string;
    tax_rate: string;
    notes: string | null;
  }>(
    `SELECT id, estimate_number, customer_id, branch_id, status,
            discount_type, discount_value::text, COALESCE(discount_amount, 0)::text AS discount_amount,
            COALESCE(other_charges, 0)::text AS other_charges, tax_rate::text, notes
       FROM estimates WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, estimateId]
  );
  if (estRes.rows.length === 0) throw new AccountingError(404, 'Estimate not found');
  const est = estRes.rows[0];
  if (est.status === 'invoiced') {
    throw new AccountingError(409, `Estimate ${est.estimate_number} has already been converted to an invoice`);
  }
  if (est.status !== 'accepted') {
    throw new AccountingError(409, 'Only an accepted estimate can be converted', 'ESTIMATE_NOT_ACCEPTED');
  }

  const linesRes = await tx.query<{
    item_id: number | null;
    variant_id: number | null;
    description: string;
    quantity: string;
    unit_cost: string;
    rate: string;
    taxable: boolean;
  }>(
    `SELECT item_id, variant_id, description, quantity::text, unit_cost::text, rate::text, taxable
       FROM estimate_lines WHERE company_id = $1 AND estimate_id = $2 ORDER BY line_order ASC`,
    [companyId, estimateId]
  );

  return createInvoiceOrSalesReceipt(tx, companyId, actor, {
    customerId: Number(est.customer_id),
    branchId: est.branch_id !== null ? Number(est.branch_id) : null,
    taxRate: est.tax_rate,
    discountType: (est.discount_type as 'amount' | 'percent' | null) ?? null,
    discountValue: est.discount_value,
    discountAmount: est.discount_amount,
    otherCharges: est.other_charges,
    sourceEstimateId: estimateId,
    notes: est.notes || `Converted from Estimate ${est.estimate_number}`,
    lines: linesRes.rows.map(l => ({
      itemId: l.item_id !== null ? Number(l.item_id) : null,
      variantId: l.variant_id !== null ? Number(l.variant_id) : null,
      description: l.description,
      quantity: l.quantity,
      unitCost: l.unit_cost,
      rate: l.rate,
      taxable: l.taxable,
    })),
  });
}

export async function convertEstimateToSalesOrder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  estimateId: number,
  options: { idempotencyKey?: string | null } = {}
) {
  const idem = await checkRouteIdempotency<{ salesOrder: any }>(
    tx,
    companyId,
    'estimate_convert_sales_order',
    options.idempotencyKey,
    { estimateId }
  );
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  let sourceTable: 'estimates' | 'quotes' = 'estimates';
  let estRes = await tx.query<any>(
    `SELECT id, estimate_number, customer_id, branch_id, status, estimate_date::text, expiry_date::text,
            currency_code, exchange_rate::text,
            COALESCE(gross_subtotal, subtotal)::text AS gross_subtotal,
            discount_type, discount_value::text,
            COALESCE(discount_amount, 0)::text AS discount_amount,
            COALESCE(other_charges, 0)::text AS other_charges,
            subtotal::text, tax_rate::text, tax_amount::text, total::text, notes, sales_order_id
       FROM estimates WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, estimateId]
  );
  if (estRes.rows.length === 0) {
    estRes = await tx.query<any>(
      `SELECT id, quote_number AS estimate_number, customer_id, branch_id, status, created_at::date::text AS estimate_date,
              valid_until::text AS expiry_date, currency_code, exchange_rate::text,
              COALESCE(gross_subtotal, total)::text AS gross_subtotal,
              discount_type, discount_value::text,
              COALESCE(discount_amount, 0)::text AS discount_amount,
              COALESCE(other_charges, 0)::text AS other_charges,
              '0'::text AS subtotal, tax_rate::text, '0'::text AS tax_amount, total::text, notes, sales_order_id,
              current_version
         FROM quotes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, estimateId]
    );
    if (estRes.rows.length > 0) sourceTable = 'quotes';
  }
  if (estRes.rows.length === 0) throw new AccountingError(404, 'Estimate/Quote not found');
  const est = estRes.rows[0];
  if (est.status === 'converted_to_sales_order' && est.sales_order_id) {
    const existing = await tx.query<any>(`SELECT id, sales_order_number FROM sales_orders WHERE company_id = $1 AND id = $2`, [companyId, Number(est.sales_order_id)]);
    if (existing.rows.length > 0) {
      const response = { salesOrder: { id: Number(existing.rows[0].id), salesOrderNumber: existing.rows[0].sales_order_number, estimateId, status: 'draft' }, idempotentReplay: true };
      return response;
    }
  }
  if (est.status === 'invoiced' || est.status === 'converted_to_sales_order' || est.status === 'converted') {
    throw new AccountingError(409, `Estimate ${est.estimate_number} has already been converted`);
  }
  if (est.status !== 'accepted') {
    throw new AccountingError(409, 'Only an accepted estimate/quote can be converted to a Sales Order', 'ESTIMATE_NOT_ACCEPTED');
  }

  // `printing_jobs.sales_estimate_id` references the canonical `quotes`
  // table (migration 0100). Legacy estimates created after that migration
  // may not have a mirrored quote yet, so create the mirror before any
  // downstream job insert can reference it.
  if (sourceTable === 'estimates') {
    await tx.query(
      `INSERT INTO quotes (
         id, company_id, quote_number, customer_id, title, status, current_version,
         gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
         total, valid_until, notes, created_at
       )
       VALUES (
         $1, $2, $3, $4, $5, 'converted', 1,
         $6::NUMERIC(19,4), $7, $8::NUMERIC(19,4), $9::NUMERIC(19,4), $10::NUMERIC(19,4),
         $11::NUMERIC(19,4), $12::DATE, $13, NOW()
       )
       ON CONFLICT (id) DO NOTHING`,
      [
        estimateId,
        companyId,
        est.estimate_number,
        Number(est.customer_id),
        `Estimate ${est.estimate_number}`,
        est.gross_subtotal ?? est.subtotal ?? 0,
        est.discount_type ?? null,
        est.discount_value ?? null,
        est.discount_amount ?? 0,
        est.other_charges ?? 0,
        est.total || 0,
        est.expiry_date || null,
        est.notes || null,
      ]
    );
  }

  let normalizedLines: any[] = [];
  if (sourceTable === 'estimates') {
    const linesRes = await tx.query<any>(
      `SELECT id, line_order, item_id, variant_id, description, quantity::text, unit_cost::text, rate::text, amount::text, taxable
         FROM estimate_lines WHERE company_id = $1 AND estimate_id = $2 ORDER BY line_order ASC, id ASC`,
      [companyId, estimateId]
    );
    normalizedLines = linesRes.rows.map((l: any) => ({ ...l, sourceLineId: Number(l.id) }));
  } else {
    const verRes = await tx.query<any>(
      `SELECT lines,
              COALESCE(gross_subtotal, subtotal)::text AS gross_subtotal,
              discount_type, discount_value::text,
              COALESCE(discount_amount, 0)::text AS discount_amount,
              COALESCE(other_charges, 0)::text AS other_charges,
              subtotal::text, tax_rate::text, tax_amount::text, total::text
         FROM quote_versions WHERE company_id = $1 AND quote_id = $2 AND version_no = $3`,
      [companyId, estimateId, Number(est.current_version || 1)]
    );
    if (verRes.rows.length === 0) throw new AccountingError(409, 'Quote version not found', 'ESTIMATE_NO_LINES');
    const ver = verRes.rows[0];
    // Use current version totals for SO when available
    est.gross_subtotal = ver.gross_subtotal ?? est.gross_subtotal;
    est.discount_type = ver.discount_type ?? est.discount_type;
    est.discount_value = ver.discount_value ?? est.discount_value;
    est.discount_amount = ver.discount_amount ?? est.discount_amount;
    est.other_charges = ver.other_charges ?? est.other_charges;
    est.subtotal = ver.subtotal ?? est.subtotal;
    est.tax_rate = ver.tax_rate ?? est.tax_rate;
    est.tax_amount = ver.tax_amount ?? est.tax_amount;
    est.total = ver.total ?? est.total;
    const rawLines = Array.isArray(ver.lines) ? ver.lines : (typeof ver.lines === 'string' ? JSON.parse(ver.lines) : []);
    normalizedLines = rawLines.map((l: any, idx: number) => {
      const qty = Number(l.quantity ?? 0);
      const rate = Number(l.rate ?? 0);
      const amount = Number(l.amount ?? qty * rate);
      const dep = Number(l.depositPercent ?? l.deposit_percent ?? 0);
      return {
        id: null,
        sourceLineId: null,
        line_order: idx + 1,
        item_id: l.itemId ?? l.item_id ?? null,
        variant_id: l.variantId ?? l.variant_id ?? null,
        description: String(l.description || 'Line'),
        quantity: String(qty),
        unit_cost: String(l.unitCost ?? l.unit_cost ?? 0),
        rate: String(rate),
        amount: String(amount),
        taxable: Boolean(l.taxable),
        printSpec: l.printSpec ?? l.print_spec ?? null,
        depositPercent: Number.isFinite(dep) ? dep : 0,
        preDeliveryInvoiceAllowed: Boolean(l.preDeliveryInvoiceAllowed ?? l.pre_delivery_invoice_allowed) || (Number.isFinite(dep) && dep > 0),
      };
    });
  }
  if (normalizedLines.length === 0) throw new AccountingError(409, 'Estimate/Quote has no lines', 'ESTIMATE_NO_LINES');

  const itemIds = Array.from(new Set(normalizedLines.map((l: any) => l.item_id).filter((v: any) => v != null).map((v: any) => Number(v))));
  const itemsById = new Map<number, any>();
  if (itemIds.length > 0) {
    const itemRes = await tx.query<any>(
      `SELECT id, item_type, name FROM inventory_items WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, itemIds]
    );
    for (const r of itemRes.rows) itemsById.set(Number(r.id), r);
  }

  const { roundingMode: costRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const bomByItem = new Map<string, any[]>();
  const authCostByItem = new Map<string, string>();
  for (const l of normalizedLines) {
    if (l.item_id == null) continue;
    const itemIdNum = Number(l.item_id);
    const variantIdNum = l.variant_id != null && l.variant_id !== '' ? Number(l.variant_id) : null;
    const item = itemsById.get(itemIdNum);
    if (!item) continue;
    const key = `${itemIdNum}:${variantIdNum == null ? 'null' : variantIdNum}`;
    if (!authCostByItem.has(key)) {
      const auth = await resolveAuthoritativeItemCost(tx, companyId, itemIdNum, costRoundingMode, variantIdNum);
      authCostByItem.set(key, auth.effectiveUnitCost);
    }
    if (Number(l.unit_cost || 0) <= 0) {
      l.unit_cost = authCostByItem.get(key) ?? '0';
    }
    if (item.item_type === 'printed_product' || item.item_type === 'printing_service') {
      if (!bomByItem.has(key)) {
        const bomResolved = await resolveEffectiveBom(tx, companyId, itemIdNum, variantIdNum, costRoundingMode);
        bomByItem.set(
          key,
          bomResolved.components.map((b) => ({
            rawMaterialItemId: b.rawMaterialItemId,
            raw_material_item_id: b.rawMaterialItemId,
            sku: b.rawMaterialSku,
            name: b.rawMaterialName,
            quantityPerUnit: b.quantityPerUnit,
            quantity: b.quantityPerUnit,
            usageUnit: b.rawMaterialUsageUnit,
            usage_unit: b.rawMaterialUsageUnit,
            unitCost: b.rawMaterialUsageUnitCost,
            extendedCost: b.extendedUnitCost,
            notes: b.notes || null,
          }))
        );
      }
    }
  }

  const custFxMeta = await tx.query<{ currency_code: string | null; base_currency: string | null }>(
    `SELECT c.currency_code, co.base_currency
       FROM customers c
       JOIN companies co ON co.id = c.company_id
      WHERE c.company_id = $1 AND c.id = $2
      LIMIT 1`,
    [companyId, Number(est.customer_id)]
  );
  const baseCurrency = String(custFxMeta.rows[0]?.base_currency || 'MWK').trim().toUpperCase() || 'MWK';
  const targetCurrency = String(est.currency_code || custFxMeta.rows[0]?.currency_code || baseCurrency).trim().toUpperCase() || baseCurrency;
  const orderDate = todayIsoDate();
  const fx = await resolveExchangeRate6(
    tx,
    companyId,
    targetCurrency,
    baseCurrency,
    orderDate,
    est.exchange_rate ?? undefined
  );

  const salesOrderNumber = await generateNextDocNumber(tx, companyId, 'sales_orders', 'sales_order_number', 'SO');
  const soIns = await tx.query<any>(
    `INSERT INTO sales_orders (
       company_id, sales_order_number, customer_id, branch_id, estimate_id, order_date, due_date, status,
       currency_code, exchange_rate,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       subtotal, tax_rate, tax_amount, total, notes, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6::DATE,$7::DATE,'draft',
       $8,$9::NUMERIC(19,6),
       $10::NUMERIC(19,4),$11,$12::NUMERIC(19,4),$13::NUMERIC(19,4),$14::NUMERIC(19,4),
       $15::NUMERIC(19,4),$16::NUMERIC(9,6),$17::NUMERIC(19,4),$18::NUMERIC(19,4),$19,$20
     )
     RETURNING *`,
    [
      companyId, salesOrderNumber, Number(est.customer_id), est.branch_id !== null ? Number(est.branch_id) : null, estimateId, orderDate, est.expiry_date || null,
      fx.currencyCode, fx.rateStr,
      est.gross_subtotal ?? est.subtotal ?? 0,
      est.discount_type ?? null,
      est.discount_value ?? null,
      est.discount_amount ?? 0,
      est.other_charges ?? 0,
      est.subtotal || 0, est.tax_rate || 0, est.tax_amount || 0, est.total || 0,
      est.notes || `Converted from Estimate ${est.estimate_number}`, actor.userId
    ]
  );
  const so = soIns.rows[0];
  const salesOrderId = Number(so.id);

  const createdLines: any[] = [];
  for (const l of normalizedLines) {
    const itemId = l.item_id == null ? null : Number(l.item_id);
    const item = itemId == null ? null : itemsById.get(itemId);
    if (itemId != null && !item) throw new AccountingError(404, `Inventory item ${itemId} not found for line ${l.line_order}`);
    if (item?.item_type === 'raw_material') {
      throw new AccountingError(400, `Raw material "${item.name}" cannot be sold on a Sales Order`, 'RAW_MATERIAL_NOT_SELLABLE');
    }
    let fulfillmentType: 'stock' | 'custom_print';
    let bomSnapshot: any = null;
    if (!item) {
      fulfillmentType = 'custom_print';
    } else if (item.item_type === 'stationery') {
      fulfillmentType = 'stock';
    } else if (item.item_type === 'printed_product' || item.item_type === 'printing_service') {
      fulfillmentType = 'custom_print';
      const key = `${itemId}:${l.variant_id == null ? 'null' : Number(l.variant_id)}`;
      bomSnapshot = bomByItem.get(key) || [];
    } else {
      throw new AccountingError(400, `Unsupported item type ${item.item_type} for Sales Order conversion`);
    }

    const preDeliveryInvoiceAllowed = Boolean((l as any).preDeliveryInvoiceAllowed) || Number((l as any).depositPercent || 0) > 0;
    const specJson = (l as any).printSpec ?? null;
    const depositPercent = Number((l as any).depositPercent || 0);
    const lineIns = await tx.query<any>(
      `INSERT INTO sales_order_lines (
         company_id, sales_order_id, estimate_line_id, line_order, item_id, variant_id, description,
         quantity, unit_cost, rate, amount, taxable, fulfillment_type, bom_snapshot_json, spec_json, deposit_percent, pre_delivery_invoice_allowed, status
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::NUMERIC(19,6),$9::NUMERIC(19,6),$10::NUMERIC(19,4),$11::NUMERIC(19,4),$12,$13,$14::JSONB,$15::JSONB,$16::NUMERIC(9,6),$17,'pending')
       RETURNING *`,
      [
        companyId, salesOrderId, l.sourceLineId == null ? null : Number(l.sourceLineId), Number(l.line_order), itemId, l.variant_id == null ? null : Number(l.variant_id),
        l.description, l.quantity, l.unit_cost || 0, l.rate || 0, l.amount || 0, Boolean(l.taxable), fulfillmentType,
        bomSnapshot == null ? null : JSON.stringify(bomSnapshot),
        specJson == null ? null : JSON.stringify(specJson),
        depositPercent,
        preDeliveryInvoiceAllowed
      ]
    );
    createdLines.push(lineIns.rows[0]);
  }

  if (sourceTable === 'quotes') {
    await tx.query(
      `UPDATE quotes SET status = 'converted_to_sales_order', sales_order_id = $3, decided_at = COALESCE(decided_at, NOW()), updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, estimateId, salesOrderId]
    );
  } else {
    await tx.query(
      `UPDATE estimates SET status = 'converted_to_sales_order', sales_order_id = $3, decided_at = COALESCE(decided_at, NOW()), updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, estimateId, salesOrderId]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ESTIMATE_CONVERTED_TO_SALES_ORDER',
    tableName: 'sales_orders',
    recordId: salesOrderId,
    newValues: { estimateId, estimateNumber: est.estimate_number, salesOrderNumber, lineCount: createdLines.length },
  });

  const response = {
    salesOrder: {
      id: salesOrderId,
      salesOrderNumber,
      estimateId,
      status: 'draft',
      customerId: Number(est.customer_id),
      currencyCode: fx.currencyCode,
      exchangeRate: Number(fx.rateStr),
      grossSubtotal: Number(est.gross_subtotal ?? est.subtotal ?? 0),
      discountType: (est.discount_type as 'amount' | 'percent' | null) ?? null,
      discountValue: est.discount_value !== null && est.discount_value !== undefined ? Number(est.discount_value) : null,
      discountAmount: Number(est.discount_amount ?? 0),
      otherCharges: Number(est.other_charges ?? 0),
      subtotal: Number(est.subtotal || 0),
      taxAmount: Number(est.tax_amount || 0),
      total: Number(est.total),
      lines: createdLines.map((r: any) => ({
        id: Number(r.id),
        itemId: r.item_id == null ? null : Number(r.item_id),
        fulfillmentType: r.fulfillment_type,
        quantity: Number(r.quantity),
        taxable: Boolean(r.taxable),
        bomSnapshot: r.bom_snapshot_json ?? null,
      })),
    },
  };
  await saveRouteIdempotency(tx, companyId, 'estimate_convert_sales_order', options.idempotencyKey, idem.payloadHash, 201, response, actor.userId ?? 0);
  return response;
}

// ============================================================================
// AR AGING, STATEMENTS, COLLECTIONS/REMINDERS, RECURRING INVOICES & EMAIL LOG
// ============================================================================

interface AgingInvoiceRow {
  invoiceId: number;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  balance4: bigint;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.floor((to - from) / 86400000);
}

/**
 * D-3: unapplied receipts are applied FIFO to the oldest open invoices before
 * aging buckets are computed. Buckets therefore reconcile to the net AR
 * subledger balance instead of gross invoice balances.
 */
function buildAgingBuckets(invoices: AgingInvoiceRow[], unapplied4: bigint, asOf: string) {
  const buckets = {
    current4: 0n,
    d1_30_4: 0n,
    d31_60_4: 0n,
    d61_90_4: 0n,
    d90plus4: 0n,
  };
  let remainingCredit4 = unapplied4;
  let appliedCredit4 = 0n;
  const lines: Array<{
    invoiceId: number;
    invoiceNumber: string;
    invoiceDate: string;
    dueDate: string;
    daysPastDue: number;
    creditApplied: number;
    balanceDue: number;
    originalBalanceDue: number;
  }> = [];

  for (const inv of invoices) {
    const applied4 =
      remainingCredit4 > 0n
        ? remainingCredit4 < inv.balance4
          ? remainingCredit4
          : inv.balance4
        : 0n;
    remainingCredit4 -= applied4;
    appliedCredit4 += applied4;
    const net4 = inv.balance4 - applied4;
    const days = daysBetweenIso(inv.dueDate, asOf);

    if (days <= 0) buckets.current4 += net4;
    else if (days <= 30) buckets.d1_30_4 += net4;
    else if (days <= 60) buckets.d31_60_4 += net4;
    else if (days <= 90) buckets.d61_90_4 += net4;
    else buckets.d90plus4 += net4;

    lines.push({
      invoiceId: inv.invoiceId,
      invoiceNumber: inv.invoiceNumber,
      invoiceDate: inv.invoiceDate,
      dueDate: inv.dueDate,
      daysPastDue: Math.max(0, days),
      creditApplied: toMoneyNumber(applied4),
      balanceDue: toMoneyNumber(net4),
      originalBalanceDue: toMoneyNumber(inv.balance4),
    });
  }

  return {
    buckets,
    lines,
    appliedCredit4,
    remainingCredit4,
    total4:
      buckets.current4 +
      buckets.d1_30_4 +
      buckets.d31_60_4 +
      buckets.d61_90_4 +
      buckets.d90plus4,
  };
}

export async function getCustomerAgingBuckets(
  tx: Transaction,
  companyId: number,
  customerId: number,
  asOfDate: string,
  opts: { scope?: 'all' | 'head_office' | 'branch'; branchId?: number | null } = {}
) {
  const scope = opts.scope ?? 'all';
  const branchId = opts.branchId ?? null;
  const invBranchClause =
    scope === 'all'
      ? ''
      : scope === 'head_office' || branchId == null
        ? 'AND branch_id IS NULL'
        : 'AND branch_id = $4';
  const invParams: any[] =
    scope === 'branch' && branchId != null ? [companyId, customerId, asOfDate, branchId] : [companyId, customerId, asOfDate];

  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    invoice_date: string;
    due_date: string;
    balance_due: string;
  }>(
    `SELECT id, invoice_number, invoice_date::text, due_date::text, balance_due::text
       FROM invoices
      WHERE company_id = $1 AND customer_id = $2
        AND is_sales_receipt = FALSE AND status <> 'voided'
        AND balance_due > 0 AND invoice_date <= $3::DATE
        ${invBranchClause}
      ORDER BY due_date ASC, id ASC`,
    invParams
  );

  const pmtBranchClause =
    scope === 'all'
      ? ''
      : scope === 'head_office' || branchId == null
        ? 'AND COALESCE(p.target_branch_id, p.branch_id) IS NULL'
        : 'AND COALESCE(p.target_branch_id, p.branch_id) = $4';
  const unappliedRes = await tx.query<{ unapplied: string }>(
    `SELECT COALESCE(SUM(GREATEST(p.amount - COALESCE(alloc.alloc_sum, 0), 0)), 0)::NUMERIC(19,4)::text AS unapplied
       FROM payments p
       LEFT JOIN (
         SELECT payment_id, SUM(amount) AS alloc_sum
           FROM payment_allocations WHERE company_id = $1 AND reversed_at IS NULL GROUP BY payment_id
       ) alloc ON alloc.payment_id = p.id
      WHERE p.company_id = $1 AND p.customer_id = $2 AND p.is_voided = FALSE
        AND p.payment_date <= $3::DATE
        ${pmtBranchClause}`,
    invParams
  );
  const unapplied4 = parseDecimal4(unappliedRes.rows[0]?.unapplied ?? 0);
  const rows: AgingInvoiceRow[] = invRes.rows.map(r => ({
    invoiceId: Number(r.id),
    invoiceNumber: r.invoice_number,
    invoiceDate: r.invoice_date,
    dueDate: r.due_date,
    balance4: parseDecimal4(r.balance_due),
  }));
  const built = buildAgingBuckets(rows, unapplied4, asOfDate);
  return { ...built, unapplied4 };
}

export async function getArAgingReport(tx: Transaction, companyId: number, asOfDate?: string) {
  const asOf = asOfDate ? assertIsoDate(asOfDate, 'asOfDate') : todayIsoDate();
  const res = await tx.query<{
    invoice_id: number;
    invoice_number: string;
    customer_id: number;
    customer_name: string;
    invoice_date: string;
    due_date: string;
    balance_due: string;
    days_past_due: number;
  }>(
    `SELECT i.id AS invoice_id, i.invoice_number, i.customer_id, c.company_name AS customer_name,
            i.invoice_date::text, i.due_date::text, i.balance_due::text,
            ($2::DATE - i.due_date)::INTEGER AS days_past_due
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
      WHERE i.company_id = $1
        AND i.status <> 'voided'
        AND i.is_sales_receipt = FALSE
        AND i.balance_due > 0
      ORDER BY c.company_name ASC, i.due_date ASC`,
    [companyId, asOf]
  );

  const unappliedRes = await tx.query<{ customer_id: number; unapplied: string }>(
    `SELECT p.customer_id,
            SUM(p.amount - COALESCE(alloc.alloc_sum, 0))::NUMERIC(19,4)::text AS unapplied
       FROM payments p
       LEFT JOIN (
         SELECT payment_id, SUM(amount) AS alloc_sum
           FROM payment_allocations WHERE company_id = $1 AND reversed_at IS NULL GROUP BY payment_id
       ) alloc ON alloc.payment_id = p.id
      WHERE p.company_id = $1 AND p.is_voided = FALSE
        AND p.payment_date <= $2::DATE
      GROUP BY p.customer_id`,
    [companyId, asOf]
  );
  const creditByCustomer = new Map<number, bigint>();
  for (const r of unappliedRes.rows) {
    creditByCustomer.set(Number(r.customer_id), parseDecimal4(r.unapplied));
  }

  const byCustomer = new Map<
    number,
    { customerId: number; customerName: string; invoices: AgingInvoiceRow[] }
  >();
  for (const r of res.rows) {
    const cid = Number(r.customer_id);
    const entry = byCustomer.get(cid) ?? {
      customerId: cid,
      customerName: r.customer_name,
      invoices: [],
    };
    entry.invoices.push({
      invoiceId: Number(r.invoice_id),
      invoiceNumber: r.invoice_number,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      balance4: parseDecimal4(r.balance_due),
    });
    byCustomer.set(cid, entry);
  }

  const grand = { current4: 0n, d1_30_4: 0n, d31_60_4: 0n, d61_90_4: 0n, d90plus4: 0n, total4: 0n };
  const customers = Array.from(byCustomer.values()).map(c => {
    const unapplied4 = creditByCustomer.get(c.customerId) ?? 0n;
    const aging = buildAgingBuckets(c.invoices, unapplied4, asOf);
    grand.current4 += aging.buckets.current4;
    grand.d1_30_4 += aging.buckets.d1_30_4;
    grand.d31_60_4 += aging.buckets.d31_60_4;
    grand.d61_90_4 += aging.buckets.d61_90_4;
    grand.d90plus4 += aging.buckets.d90plus4;
    grand.total4 += aging.total4;
    return {
      customerId: c.customerId,
      customerName: c.customerName,
      current: toMoneyNumber(aging.buckets.current4),
      days1To30: toMoneyNumber(aging.buckets.d1_30_4),
      days31To60: toMoneyNumber(aging.buckets.d31_60_4),
      days61To90: toMoneyNumber(aging.buckets.d61_90_4),
      daysOver90: toMoneyNumber(aging.buckets.d90plus4),
      total: toMoneyNumber(aging.total4),
      unappliedCredit: toMoneyNumber(unapplied4),
      unappliedApplied: toMoneyNumber(aging.appliedCredit4),
      remainingUnappliedCredit: toMoneyNumber(aging.remainingCredit4),
      invoices: aging.lines,
    };
  });

  return {
    asOfDate: asOf,
    customers,
    totals: {
      current: toMoneyNumber(grand.current4),
      days1To30: toMoneyNumber(grand.d1_30_4),
      days31To60: toMoneyNumber(grand.d31_60_4),
      days61To90: toMoneyNumber(grand.d61_90_4),
      daysOver90: toMoneyNumber(grand.d90plus4),
      total: toMoneyNumber(grand.total4),
    },
  };
}

interface StatementBranchMeta {
  id: number;
  branchName: string;
  branchCode: string | null;
  address: string | null;
  phone: string | null;
  isBillingDefault: boolean;
  isActive: boolean;
}

function formatAgingPayload(aging: Awaited<ReturnType<typeof getCustomerAgingBuckets>>) {
  return {
    current: toMoneyNumber(aging.buckets.current4),
    days1To30: toMoneyNumber(aging.buckets.d1_30_4),
    days31To60: toMoneyNumber(aging.buckets.d31_60_4),
    days61To90: toMoneyNumber(aging.buckets.d61_90_4),
    daysOver90: toMoneyNumber(aging.buckets.d90plus4),
    total: toMoneyNumber(aging.total4),
    unappliedCredit: toMoneyNumber(aging.unapplied4),
    unappliedApplied: toMoneyNumber(aging.appliedCredit4),
    remainingUnappliedCredit: toMoneyNumber(aging.remainingCredit4),
    invoices: aging.lines,
  };
}

async function computeSingleBillingAccountStatement(
  tx: Transaction,
  companyId: number,
  customerId: number,
  customerName: string,
  hasBranches: boolean,
  branchMap: Map<number, StatementBranchMeta>,
  targetBranchId: number | null,
  periodStart: string,
  periodEnd: string
) {
  const targetBranch = targetBranchId != null ? branchMap.get(targetBranchId) ?? null : null;
  const accountKey = targetBranch ? `branch:${targetBranch.id}` : 'head_office';
  const accountLabel = targetBranch
    ? targetBranch.branchName
    : hasBranches
      ? 'Head Office'
      : customerName;
  const branchCode = targetBranch?.branchCode || '';

  const branchClauseInv = targetBranchId == null ? 'AND branch_id IS NULL' : 'AND branch_id = $4';
  const branchClausePmtAlloc =
    targetBranchId == null
      ? 'AND COALESCE(pa.target_branch_id, inv.branch_id) IS NULL'
      : 'AND COALESCE(pa.target_branch_id, inv.branch_id) = $4';
  const branchClausePmtUnapplied =
    targetBranchId == null
      ? 'AND COALESCE(p.target_branch_id, p.branch_id) IS NULL'
      : 'AND COALESCE(p.target_branch_id, p.branch_id) = $4';
  const priorParams: any[] =
    targetBranchId == null ? [companyId, customerId, periodStart] : [companyId, customerId, periodStart, targetBranchId];

  const [priorInv, priorCm, priorAllocPmt, priorUnappliedPmt] = await Promise.all([
    tx.query<{ s: string }>(
      `SELECT COALESCE(SUM(total), 0)::NUMERIC(19,4)::text AS s FROM invoices
        WHERE company_id = $1 AND customer_id = $2
          AND is_sales_receipt = FALSE AND status <> 'voided'
          AND invoice_date < $3::DATE ${branchClauseInv}`,
      priorParams
    ),
    tx.query<{ s: string }>(
      `SELECT COALESCE(SUM(total), 0)::NUMERIC(19,4)::text AS s FROM credit_memos
        WHERE company_id = $1 AND customer_id = $2
          AND status <> 'voided'
          AND credit_date < $3::DATE ${branchClauseInv}`,
      priorParams
    ),
    tx.query<{ s: string }>(
      `SELECT COALESCE(SUM(pa.amount), 0)::NUMERIC(19,4)::text AS s
         FROM payment_allocations pa
         JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id
         JOIN invoices inv ON inv.company_id = pa.company_id AND inv.id = pa.invoice_id
        WHERE pa.company_id = $1 AND p.customer_id = $2
          AND p.is_voided = FALSE
          AND p.payment_date < $3::DATE
          AND pa.reversed_at IS NULL
          ${branchClausePmtAlloc}`,
      priorParams
    ),
    tx.query<{ s: string }>(
      `SELECT COALESCE(SUM(GREATEST(p.amount - COALESCE(alloc.alloc_sum, 0), 0)), 0)::NUMERIC(19,4)::text AS s
         FROM payments p
         LEFT JOIN (
           SELECT payment_id, SUM(amount) AS alloc_sum
             FROM payment_allocations WHERE company_id = $1 AND reversed_at IS NULL GROUP BY payment_id
         ) alloc ON alloc.payment_id = p.id
        WHERE p.company_id = $1 AND p.customer_id = $2
          AND p.is_voided = FALSE
          AND p.payment_date < $3::DATE
          ${branchClausePmtUnapplied}`,
      priorParams
    ),
  ]);

  const openingBal4 =
    parseDecimal4(priorInv.rows[0].s) -
    parseDecimal4(priorCm.rows[0].s) -
    parseDecimal4(priorAllocPmt.rows[0].s) -
    parseDecimal4(priorUnappliedPmt.rows[0].s);

  const periodInvParams: any[] =
    targetBranchId == null
      ? [companyId, customerId, periodStart, periodEnd]
      : [companyId, customerId, periodStart, periodEnd, targetBranchId];
  const periodBranchClause = targetBranchId == null ? 'AND branch_id IS NULL' : 'AND branch_id = $5';

  const [invRes, cmRes, pmtRes] = await Promise.all([
    tx.query<{
      id: number;
      invoice_date: string;
      invoice_number: string;
      notes: string | null;
      total: string;
    }>(
      `SELECT id, invoice_date::text, invoice_number, notes, total::text
         FROM invoices
        WHERE company_id = $1 AND customer_id = $2
          AND is_sales_receipt = FALSE AND status <> 'voided'
          AND invoice_date BETWEEN $3::DATE AND $4::DATE
          ${periodBranchClause}
        ORDER BY invoice_date ASC, id ASC`,
      periodInvParams
    ),
    tx.query<{
      id: number;
      credit_date: string;
      credit_number: string;
      memo: string | null;
      total: string;
    }>(
      `SELECT id, credit_date::text, credit_number, memo, total::text
         FROM credit_memos
        WHERE company_id = $1 AND customer_id = $2
          AND status <> 'voided'
          AND credit_date BETWEEN $3::DATE AND $4::DATE
          ${periodBranchClause}
        ORDER BY credit_date ASC, id ASC`,
      periodInvParams
    ),
    tx.query<{
      id: number;
      payment_date: string;
      payment_number: string;
      payment_method: string;
      reference_number: string | null;
      memo: string | null;
      amount: string;
      branch_id: number | null;
      target_branch_id: number | null;
      cross_branch_confirmed: boolean;
      alloc_confirmed_username: string | null;
      allocation_confirmed_at: string | null;
    }>(
      `SELECT p.id, p.payment_date::text, p.payment_number, p.payment_method,
              p.reference_number, p.memo, p.amount::text,
              p.branch_id, p.target_branch_id, p.cross_branch_confirmed,
              u.username AS alloc_confirmed_username, p.allocation_confirmed_at::text
         FROM payments p
         LEFT JOIN users u ON u.id = p.allocation_confirmed_by_user_id
        WHERE p.company_id = $1 AND p.customer_id = $2
          AND p.is_voided = FALSE
          AND p.payment_date BETWEEN $3::DATE AND $4::DATE
        ORDER BY p.payment_date ASC, p.id ASC`,
      [companyId, customerId, periodStart, periodEnd]
    ),
  ]);

  const pmtIds = pmtRes.rows.map(p => Number(p.id));
  const allocByPayment = new Map<
    number,
    Array<{
      targetBranchId: number | null;
      payerBranchId: number | null;
      amount4: bigint;
      invoiceNumber: string;
      confirmedByUsername: string | null;
      confirmedAt: string | null;
    }>
  >();
  if (pmtIds.length > 0) {
    const aRes = await tx.query<{
      payment_id: number;
      amount: string;
      invoice_number: string;
      invoice_branch_id: number | null;
      payer_branch_id: number | null;
      target_branch_id: number | null;
      confirmed_by_username: string | null;
      confirmed_at: string | null;
    }>(
      `SELECT pa.payment_id, pa.amount::text, inv.invoice_number,
              inv.branch_id AS invoice_branch_id, pa.payer_branch_id,
              COALESCE(pa.target_branch_id, inv.branch_id) AS target_branch_id,
              cu.username AS confirmed_by_username, pa.confirmed_at::text
         FROM payment_allocations pa
         JOIN invoices inv ON inv.company_id = pa.company_id AND inv.id = pa.invoice_id
         LEFT JOIN users cu ON cu.id = pa.confirmed_by_user_id
        WHERE pa.company_id = $1 AND pa.payment_id = ANY($2::BIGINT[])
          AND pa.reversed_at IS NULL
        ORDER BY pa.id ASC`,
      [companyId, pmtIds]
    );
    for (const a of aRes.rows) {
      const pid = Number(a.payment_id);
      const arr = allocByPayment.get(pid) ?? [];
      arr.push({
        targetBranchId: a.target_branch_id !== null ? Number(a.target_branch_id) : null,
        payerBranchId: a.payer_branch_id !== null ? Number(a.payer_branch_id) : null,
        amount4: parseDecimal4(a.amount),
        invoiceNumber: a.invoice_number,
        confirmedByUsername: a.confirmed_by_username || null,
        confirmedAt: a.confirmed_at || null,
      });
      allocByPayment.set(pid, arr);
    }
  }

  interface RawStatementEntry {
    recordId: number;
    recordType: 'Invoice' | 'Payment' | 'Credit Memo';
    date: string;
    number: string;
    reference: string;
    description: string;
    signedAmount4: bigint;
    accountKey: string;
    accountLabel: string;
    branchId: number | null;
    branchName: string;
    branchCode: string;
    payerBranchId?: number | null;
    payerBranchLabel?: string | null;
    targetBranchId?: number | null;
    targetBranchLabel?: string | null;
    isCrossBranch?: boolean;
    confirmedByUsername?: string | null;
    confirmedAt?: string | null;
  }

  const rawEntries: RawStatementEntry[] = [];

  for (const inv of invRes.rows) {
    rawEntries.push({
      recordId: Number(inv.id),
      recordType: 'Invoice',
      date: inv.invoice_date,
      number: inv.invoice_number,
      reference: inv.invoice_number,
      description: inv.notes?.trim() || 'Invoice',
      signedAmount4: parseDecimal4(inv.total),
      accountKey,
      accountLabel,
      branchId: targetBranchId,
      branchName: targetBranch?.branchName || (hasBranches ? 'Head Office' : customerName),
      branchCode,
    });
  }

  for (const cm of cmRes.rows) {
    rawEntries.push({
      recordId: Number(cm.id),
      recordType: 'Credit Memo',
      date: cm.credit_date,
      number: cm.credit_number,
      reference: cm.credit_number,
      description: cm.memo?.trim() || 'Credit Memo',
      signedAmount4: -parseDecimal4(cm.total),
      accountKey,
      accountLabel,
      branchId: targetBranchId,
      branchName: targetBranch?.branchName || (hasBranches ? 'Head Office' : customerName),
      branchCode,
    });
  }

  for (const p of pmtRes.rows) {
    const pid = Number(p.id);
    const totalPmt4 = parseDecimal4(p.amount);
    const allocs = allocByPayment.get(pid) ?? [];
    const totalAllocated4 = allocs.reduce((acc, a) => acc + a.amount4, 0n);
    const unapplied4 = totalPmt4 > totalAllocated4 ? totalPmt4 - totalAllocated4 : 0n;

    const matchingAllocs = allocs.filter(a => (a.targetBranchId ?? null) === targetBranchId);
    const allocToTarget4 = matchingAllocs.reduce((acc, a) => acc + a.amount4, 0n);
    const pmtUnappliedOwner = p.target_branch_id !== null ? Number(p.target_branch_id) : (p.branch_id !== null ? Number(p.branch_id) : null);
    const unappliedToTarget4 = unapplied4 > 0n && pmtUnappliedOwner === targetBranchId ? unapplied4 : 0n;
    const creditToTarget4 = allocToTarget4 + unappliedToTarget4;

    if (creditToTarget4 <= 0n) continue;

    const payerBranchId = p.branch_id !== null ? Number(p.branch_id) : null;
    const payerLabel =
      payerBranchId != null
        ? (branchMap.get(payerBranchId)?.branchName || `Branch #${payerBranchId}`)
        : hasBranches
          ? 'Head Office'
          : customerName;
    const targetLabel =
      targetBranchId != null
        ? (branchMap.get(targetBranchId)?.branchName || `Branch #${targetBranchId}`)
        : hasBranches
          ? 'Head Office'
          : customerName;
    const isCrossBranch = payerBranchId !== targetBranchId;
    const invNumbers = matchingAllocs.map(a => a.invoiceNumber);
    const confirmedBy =
      matchingAllocs.find(a => a.confirmedByUsername)?.confirmedByUsername ||
      p.alloc_confirmed_username ||
      null;
    const confirmedAt =
      matchingAllocs.find(a => a.confirmedAt)?.confirmedAt ||
      p.allocation_confirmed_at ||
      null;

    const baseMemo = (p.memo?.trim() || p.payment_method || 'Payment').trim();
    const invSuffix = invNumbers.length > 0 ? ` (${invNumbers.join(', ')})` : '';
    const unappliedSuffix =
      unappliedToTarget4 > 0n && allocToTarget4 === 0n && totalPmt4 > unappliedToTarget4
        ? ' (Unapplied Remainder)'
        : '';
    const description = isCrossBranch
      ? `Paid by ${payerLabel} · Settling ${targetLabel}${invSuffix}${unappliedSuffix}${p.memo?.trim() ? ` — ${p.memo.trim()}` : ''}`
      : `${baseMemo}${invSuffix}${unappliedSuffix}`;

    rawEntries.push({
      recordId: pid,
      recordType: 'Payment',
      date: p.payment_date,
      number: p.payment_number,
      reference: p.reference_number?.trim() ? `${p.payment_number} · ${p.reference_number.trim()}` : p.payment_number,
      description,
      signedAmount4: -creditToTarget4,
      accountKey,
      accountLabel,
      branchId: targetBranchId,
      branchName: targetBranch?.branchName || (hasBranches ? 'Head Office' : customerName),
      branchCode,
      payerBranchId,
      payerBranchLabel: payerLabel,
      targetBranchId,
      targetBranchLabel: targetLabel,
      isCrossBranch,
      confirmedByUsername: confirmedBy,
      confirmedAt,
    });
  }

  rawEntries.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.number !== b.number) return a.number < b.number ? -1 : 1;
    return a.recordId - b.recordId;
  });

  let running4 = openingBal4;
  let totalInvoiced4 = 0n;
  let totalPaid4 = 0n;
  let totalCredits4 = 0n;

  const lines = rawEntries.map(e => {
    running4 += e.signedAmount4;
    if (e.recordType === 'Invoice') totalInvoiced4 += e.signedAmount4;
    else if (e.recordType === 'Payment') totalPaid4 += -e.signedAmount4;
    else if (e.recordType === 'Credit Memo') totalCredits4 += -e.signedAmount4;

    return {
      recordId: e.recordId,
      recordType: e.recordType,
      date: e.date,
      type: e.recordType,
      number: e.number,
      reference: e.reference,
      description: e.description,
      charge: e.signedAmount4 > 0n ? toMoneyNumber(e.signedAmount4) : 0,
      debit: e.signedAmount4 > 0n ? toMoneyNumber(e.signedAmount4) : 0,
      credit: e.signedAmount4 < 0n ? toMoneyNumber(-e.signedAmount4) : 0,
      runningBalance: toMoneyNumber(running4),
      accountKey: e.accountKey,
      accountLabel: e.accountLabel,
      branchId: e.branchId,
      branchName: e.branchName,
      branchCode: e.branchCode,
      payerBranchId: e.payerBranchId ?? null,
      payerBranchLabel: e.payerBranchLabel ?? null,
      targetBranchId: e.targetBranchId ?? null,
      targetBranchLabel: e.targetBranchLabel ?? null,
      isCrossBranch: Boolean(e.isCrossBranch),
      confirmedByUsername: e.confirmedByUsername ?? null,
      confirmedAt: e.confirmedAt ?? null,
    };
  });

  const agingRaw = await getCustomerAgingBuckets(tx, companyId, customerId, periodEnd, {
    scope: targetBranchId == null ? 'head_office' : 'branch',
    branchId: targetBranchId,
  });

  return {
    accountKey,
    accountLabel,
    accountType: targetBranch ? ('branch' as const) : ('head_office' as const),
    branchId: targetBranchId,
    branchName: targetBranch?.branchName || (hasBranches ? 'Head Office' : customerName),
    branchCode,
    branchAddress: targetBranch?.address || '',
    branchPhone: targetBranch?.phone || '',
    openingBal4,
    closingBal4: running4,
    totalInvoiced4,
    totalPaid4,
    totalCredits4,
    openingBalance: toMoneyNumber(openingBal4),
    closingBalance: toMoneyNumber(running4),
    totalInvoiced: toMoneyNumber(totalInvoiced4),
    totalPaid: toMoneyNumber(totalPaid4),
    totalCredits: toMoneyNumber(totalCredits4),
    lines,
    aging: formatAgingPayload(agingRaw),
  };
}

export async function generateCustomerStatement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    periodStart?: string;
    periodEnd?: string;
    saveSnapshot?: boolean;
    statementType?: 'individual' | 'consolidated' | string | null;
    scope?: 'individual' | 'head_office' | 'branch' | 'consolidated' | string | null;
    branchId?: number | null;
  }
) {
  const customerId = Number(input.customerId);
  const custRes = await tx.query<{
    id: number;
    company_name: string;
    customer_code: string | null;
    email: string | null;
    phone: string | null;
    balance: string;
    currency_code: string;
    billing_address: string | null;
    tax_registration_number: string | null;
  }>(
    `SELECT id, company_name, customer_code, email, phone, balance::text, currency_code,
            billing_address, tax_registration_number
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) throw new AccountingError(404, 'Customer not found');
  const cust = custRes.rows[0];

  const periodEnd = input.periodEnd ? assertIsoDate(input.periodEnd, 'periodEnd') : todayIsoDate();
  const periodStart = input.periodStart ? assertIsoDate(input.periodStart, 'periodStart') : `${periodEnd.slice(0, 7)}-01`;
  if (periodStart > periodEnd) {
    throw new AccountingError(400, 'periodStart must be on or before periodEnd', 'INVALID_STATEMENT_PERIOD');
  }

  const branchRes = await tx.query<{
    id: number;
    branch_name: string;
    branch_code: string | null;
    address: string | null;
    phone: string | null;
    is_billing_default: boolean;
    is_active: boolean;
  }>(
    `SELECT id, branch_name, branch_code, address, phone, is_billing_default, is_active
       FROM customer_branches
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY is_billing_default DESC, LOWER(branch_name) ASC, id ASC`,
    [companyId, customerId]
  );
  const branches: StatementBranchMeta[] = branchRes.rows.map(b => ({
    id: Number(b.id),
    branchName: b.branch_name,
    branchCode: b.branch_code || null,
    address: b.address || null,
    phone: b.phone || null,
    isBillingDefault: Boolean(b.is_billing_default),
    isActive: Boolean(b.is_active),
  }));
  const branchMap = new Map<number, StatementBranchMeta>();
  for (const b of branches) branchMap.set(b.id, b);
  const hasBranches = branches.length > 0;

  const rawType = String(input.statementType || '').trim().toLowerCase();
  const rawScope = String(input.scope || '').trim().toLowerCase();
  const isConsolidated = rawType === 'consolidated' || rawScope === 'consolidated';

  let statement: any;
  let persistScope: 'individual' | 'head_office' | 'branch' | 'consolidated' = 'individual';
  let persistBranchId: number | null = null;
  let openingBal4 = 0n;
  let closingBal4 = 0n;

  if (isConsolidated) {
    const accountTargets: Array<number | null> = [null, ...branches.map(b => b.id)];
    const accountStatements = [];
    for (const targetBranchId of accountTargets) {
      accountStatements.push(
        await computeSingleBillingAccountStatement(
          tx,
          companyId,
          customerId,
          cust.company_name,
          hasBranches,
          branchMap,
          targetBranchId,
          periodStart,
          periodEnd
        )
      );
    }

    let consOpening4 = 0n;
    let consClosing4 = 0n;
    let consInvoiced4 = 0n;
    let consPaid4 = 0n;
    let consCredits4 = 0n;
    const allRawLines: any[] = [];

    const accountsSummary = accountStatements.map(acct => {
      consOpening4 += acct.openingBal4;
      consClosing4 += acct.closingBal4;
      consInvoiced4 += acct.totalInvoiced4;
      consPaid4 += acct.totalPaid4;
      consCredits4 += acct.totalCredits4;
      for (const l of acct.lines) {
        allRawLines.push(l);
      }
      return {
        accountKey: acct.accountKey,
        accountLabel: acct.accountLabel,
        accountType: acct.accountType,
        branchId: acct.branchId,
        branchName: acct.branchName,
        branchCode: acct.branchCode,
        openingBalance: acct.openingBalance,
        totalInvoiced: acct.totalInvoiced,
        totalPaid: acct.totalPaid,
        totalCredits: acct.totalCredits,
        closingBalance: acct.closingBalance,
        aging: acct.aging,
      };
    });

    allRawLines.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.number !== b.number) return a.number < b.number ? -1 : 1;
      return (a.branchId ?? 0) - (b.branchId ?? 0) || a.recordId - b.recordId;
    });

    let consRunning4 = consOpening4;
    const consolidatedLines = allRawLines.map(l => {
      const delta4 = parseDecimal4(l.debit || 0) - parseDecimal4(l.credit || 0);
      consRunning4 += delta4;
      return {
        ...l,
        runningBalance: toMoneyNumber(consRunning4),
      };
    });

    const agingAll = await getCustomerAgingBuckets(tx, companyId, customerId, periodEnd, { scope: 'all' });
    const headOfficeAcct = accountsSummary.find(a => a.branchId === null);

    openingBal4 = consOpening4;
    closingBal4 = consClosing4;
    persistScope = 'consolidated';
    persistBranchId = null;

    statement = {
      customerId,
      customerName: cust.company_name,
      customerCode: cust.customer_code ?? '',
      customerEmail: cust.email || '',
      customerPhone: cust.phone || '',
      billingAddress: cust.billing_address || '',
      taxRegistrationNumber: cust.tax_registration_number || '',
      currencyCode: cust.currency_code || 'MWK',
      periodStart,
      periodEnd,
      statementType: 'consolidated' as const,
      scope: 'consolidated' as const,
      hasBranches,
      accountKey: 'consolidated',
      accountLabel: 'Consolidated Institution Statement',
      branchId: null,
      branchName: null,
      branchCode: '',
      headOfficeBalance: headOfficeAcct ? headOfficeAcct.closingBalance : 0,
      institutionBalance: toMoneyNumber(consClosing4),
      branches,
      accounts: accountsSummary,
      branchSubtotals: accountsSummary,
      openingBalance: toMoneyNumber(consOpening4),
      closingBalance: toMoneyNumber(consClosing4),
      totalInvoiced: toMoneyNumber(consInvoiced4),
      totalPaid: toMoneyNumber(consPaid4),
      totalCredits: toMoneyNumber(consCredits4),
      lines: consolidatedLines,
      aging: formatAgingPayload(agingAll),
    };
  } else {
    const hasBranchIdParam =
      input.branchId !== undefined && input.branchId !== null && String(input.branchId).trim() !== '';
    const targetBranchId =
      rawScope === 'head_office'
        ? null
        : hasBranchIdParam
          ? await resolveCustomerBranchId(tx, companyId, customerId, input.branchId)
          : null;
    if (rawScope === 'branch' && targetBranchId == null) {
      throw new AccountingError(400, 'branchId is required for a branch statement', 'BRANCH_REQUIRED');
    }

    const acct = await computeSingleBillingAccountStatement(
      tx,
      companyId,
      customerId,
      cust.company_name,
      hasBranches,
      branchMap,
      targetBranchId,
      periodStart,
      periodEnd
    );

    openingBal4 = acct.openingBal4;
    closingBal4 = acct.closingBal4;
    persistScope = hasBranches ? (targetBranchId == null ? 'head_office' : 'branch') : 'individual';
    persistBranchId = targetBranchId;

    const targetBranch = targetBranchId != null ? branchMap.get(targetBranchId) ?? null : null;

    statement = {
      customerId,
      customerName: cust.company_name,
      customerCode: cust.customer_code ?? '',
      customerEmail: cust.email || '',
      customerPhone: targetBranch?.phone || cust.phone || '',
      billingAddress: targetBranch?.address || cust.billing_address || '',
      taxRegistrationNumber: cust.tax_registration_number || '',
      currencyCode: cust.currency_code || 'MWK',
      periodStart,
      periodEnd,
      statementType: 'individual' as const,
      scope: persistScope,
      hasBranches,
      accountKey: acct.accountKey,
      accountLabel: acct.accountLabel,
      branchId: targetBranchId,
      branchName: targetBranch ? targetBranch.branchName : (hasBranches ? 'Head Office' : null),
      branchCode: targetBranch?.branchCode || '',
      branchAddress: targetBranch?.address || '',
      branchPhone: targetBranch?.phone || '',
      branches,
      accounts: undefined,
      branchSubtotals: undefined,
      openingBalance: acct.openingBalance,
      closingBalance: acct.closingBalance,
      totalInvoiced: acct.totalInvoiced,
      totalPaid: acct.totalPaid,
      totalCredits: acct.totalCredits,
      lines: acct.lines,
      aging: acct.aging,
    };
  }

  let statementId: number | null = null;
  if (input.saveSnapshot) {
    const ins = await tx.query<{ id: number }>(
      `INSERT INTO customer_statements (
         company_id, customer_id, statement_scope, branch_id, statement_date, period_start, period_end,
         opening_balance, closing_balance, snapshot_json
       ) VALUES ($1, $2, $3, $4, $5::DATE, $6::DATE, $7::DATE, $8::NUMERIC(19,4), $9::NUMERIC(19,4), $10::JSONB)
       RETURNING id`,
      [
        companyId,
        customerId,
        persistScope,
        persistBranchId,
        todayIsoDate(),
        periodStart,
        periodEnd,
        formatDecimal4(openingBal4),
        formatDecimal4(closingBal4),
        JSON.stringify(statement),
      ]
    );
    statementId = Number(ins.rows[0].id);
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'CUSTOMER_STATEMENT_GENERATED',
      tableName: 'customer_statements',
      recordId: statementId,
      newValues: {
        customerId,
        statementScope: persistScope,
        branchId: persistBranchId,
        periodStart,
        periodEnd,
        closingBalance: formatDecimal4(closingBal4),
      },
    });
  }

  return stripTransportReserveFields({ ...statement, statementId });
}

export async function listCustomerStatements(
  tx: Transaction,
  companyId: number,
  customerId: number,
  limit = 25
) {
  const res = await tx.query<{
    id: number;
    statement_scope: string;
    branch_id: number | null;
    branch_name: string | null;
    branch_code: string | null;
    statement_date: string;
    period_start: string;
    period_end: string;
    opening_balance: string;
    closing_balance: string;
    emailed_at: string | null;
    created_at: string;
  }>(
    `SELECT cs.id, cs.statement_scope, cs.branch_id, cb.branch_name, cb.branch_code,
            cs.statement_date::text, cs.period_start::text, cs.period_end::text,
            cs.opening_balance::text, cs.closing_balance::text, cs.emailed_at::text, cs.created_at::text
       FROM customer_statements cs
       LEFT JOIN customer_branches cb ON cb.company_id = cs.company_id AND cb.id = cs.branch_id
      WHERE cs.company_id = $1 AND cs.customer_id = $2
      ORDER BY cs.statement_date DESC, cs.id DESC
      LIMIT $3`,
    [companyId, customerId, Math.min(Math.max(Number(limit) || 25, 1), 100)]
  );
  return res.rows.map(r => ({
    statementId: Number(r.id),
    statementScope: r.statement_scope || 'individual',
    branchId: r.branch_id !== null ? Number(r.branch_id) : null,
    branchName:
      r.statement_scope === 'consolidated'
        ? 'Consolidated Institution'
        : r.statement_scope === 'head_office'
          ? 'Head Office'
          : r.branch_name || null,
    branchCode: r.branch_code || null,
    statementDate: r.statement_date,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    openingBalance: toMoneyNumber(parseDecimal4(r.opening_balance)),
    closingBalance: toMoneyNumber(parseDecimal4(r.closing_balance)),
    emailedAt: r.emailed_at,
    createdAt: r.created_at,
  }));
}

/**
 * Queues a statement email for the tenant delivery worker and records it in
 * email_log. Mirrors the existing reminder flow, which is also queued.
 */
export async function sendCustomerStatement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    periodStart?: string;
    periodEnd?: string;
    recipient?: string | null;
    statementType?: 'individual' | 'consolidated' | string | null;
    scope?: 'individual' | 'head_office' | 'branch' | 'consolidated' | string | null;
    branchId?: number | null;
  }
) {
  const statement = await generateCustomerStatement(tx, companyId, actor, {
    customerId: input.customerId,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    statementType: input.statementType,
    scope: input.scope,
    branchId: input.branchId,
    saveSnapshot: true,
  });
  const recipient = String(input.recipient || statement.customerEmail || '').trim();
  if (!recipient) {
    throw new AccountingError(400, 'A recipient email address is required', 'MISSING_RECIPIENT');
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) {
    throw new AccountingError(400, 'Recipient email address is invalid', 'INVALID_RECIPIENT');
  }

  const scopeSuffix =
    statement.statementType === 'consolidated'
      ? ' [Consolidated Institution Statement]'
      : statement.accountLabel && statement.accountLabel !== statement.customerName
        ? ` [${statement.accountLabel}]`
        : '';
  const subject = `Statement ${statement.periodStart} to ${statement.periodEnd} — ${statement.customerName}${scopeSuffix}`;
  const body = [
    `Customer: ${statement.customerName} (${statement.customerCode})`,
    ...(statement.accountLabel ? [`Billing Scope: ${statement.accountLabel}`] : []),
    `Statement period: ${statement.periodStart} to ${statement.periodEnd}`,
    `Opening balance: ${statement.openingBalance.toFixed(2)} ${statement.currencyCode}`,
    `Closing balance: ${statement.closingBalance.toFixed(2)} ${statement.currencyCode}`,
    '',
    ...statement.lines.map(
      (l: any) =>
        `${l.date}  ${statement.statementType === 'consolidated' && l.accountLabel ? `[${l.accountLabel}] ` : ''}${l.type} ${l.number}  charge ${l.charge.toFixed(2)}  credit ${l.credit.toFixed(2)}  balance ${l.runningBalance.toFixed(2)}`
    ),
  ].join('\n');

  const emailIns = await tx.query<{ id: number }>(
    `INSERT INTO email_log (company_id, recipient, subject, entity_type, entity_id, status, sent_by, body)
     VALUES ($1, $2, $3, 'customer_statement', $4, 'queued', $5, $6)
     RETURNING id`,
    [companyId, recipient, subject, statement.statementId, actor.userId, body]
  );
  await tx.query(
    `UPDATE customer_statements SET emailed_at = NOW() WHERE company_id = $1 AND id = $2`,
    [companyId, statement.statementId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_STATEMENT_SENT',
    tableName: 'customer_statements',
    recordId: statement.statementId ?? input.customerId,
    newValues: {
      recipient,
      emailLogId: Number(emailIns.rows[0].id),
      statementType: statement.statementType,
      scope: statement.scope,
      branchId: statement.branchId,
      periodStart: statement.periodStart,
      periodEnd: statement.periodEnd,
    },
  });

  return {
    statementId: statement.statementId,
    emailLogId: Number(emailIns.rows[0].id),
    recipient,
    subject,
    statementType: statement.statementType,
    scope: statement.scope,
    branchId: statement.branchId,
    periodStart: statement.periodStart,
    periodEnd: statement.periodEnd,
    closingBalance: statement.closingBalance,
  };
}

export async function listRecurringInvoices(tx: Transaction, companyId: number) {
  const hdrs = await tx.query<any>(
    `SELECT r.id, r.customer_id, c.company_name AS customer_name, c.customer_status, c.credit_limit::text,
            r.frequency, r.start_date::text, r.end_date::text, r.next_due::text, r.last_generated_date::text,
            r.generated_count, r.is_active, r.paused_at::text, COALESCE(r.version, 1) AS version,
            COALESCE(r.auto_post, TRUE) AS auto_post, COALESCE(r.requires_approval, FALSE) AS requires_approval,
            r.last_run_status, r.last_run_error,
            r.tax_rate::text, r.notes
       FROM recurring_invoices r
       JOIN customers c ON c.company_id = r.company_id AND c.id = r.customer_id
      WHERE r.company_id = $1
      ORDER BY r.next_due ASC, r.id DESC`,
    [companyId]
  );
  if (hdrs.rows.length === 0) return [];
  const ids = hdrs.rows.map(r => Number(r.id));
  const linesRes = await tx.query<any>(
    `SELECT recurring_invoice_id, item_id, description, quantity::text, rate::text, is_taxable
       FROM recurring_invoice_lines
      WHERE company_id = $1 AND recurring_invoice_id = ANY($2::BIGINT[])
      ORDER BY line_order ASC`,
    [companyId, ids]
  );
  const linesMap = new Map<number, any[]>();
  for (const l of linesRes.rows) {
    const rid = Number(l.recurring_invoice_id);
    const arr = linesMap.get(rid) ?? [];
    arr.push({
      itemId: l.item_id !== null ? Number(l.item_id) : null,
      description: l.description,
      quantity: Number(l.quantity),
      rate: toMoneyNumber(parseDecimal4(l.rate)),
      taxable: Boolean(l.is_taxable),
    });
    linesMap.set(rid, arr);
  }
  return hdrs.rows.map(r => ({
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    customerStatus: r.customer_status,
    frequency: r.frequency,
    startDate: r.start_date,
    endDate: r.end_date,
    nextDue: r.next_due,
    lastGeneratedDate: r.last_generated_date,
    generatedCount: Number(r.generated_count),
    isActive: Boolean(r.is_active),
    isPaused: Boolean(r.paused_at) || !Boolean(r.is_active),
    pausedAt: r.paused_at || null,
    version: Number(r.version ?? 1),
    autoPost: Boolean(r.auto_post ?? true),
    requiresApproval: Boolean(r.requires_approval ?? false),
    lastRunStatus: r.last_run_status || null,
    lastRunError: r.last_run_error || null,
    taxRate: Number(r.tax_rate),
    notes: r.notes || '',
    lines: linesMap.get(Number(r.id)) ?? [],
  }));
}

export async function createRecurringInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    frequency: 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'annual';
    startDate?: string;
    endDate?: string | null;
    taxRate?: string | number;
    notes?: string | null;
    requiresApproval?: boolean;
    autoPost?: boolean;
    lines: InvoiceLineInput[];
  }
) {
  const startDate = input.startDate ? assertIsoDate(input.startDate, 'startDate') : todayIsoDate();
  if (!['weekly', 'biweekly', 'monthly', 'quarterly', 'annual'].includes(input.frequency)) {
    throw new AccountingError(400, 'Invalid recurring frequency');
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new AccountingError(400, 'At least one recurring line is required');
  }
  const customerId = Number(input.customerId);
  const custRes = await tx.query<{
    id: number;
    company_name: string;
    customer_status: string;
    credit_limit: string | null;
  }>(
    `SELECT id, company_name, customer_status, credit_limit::text
       FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  const customer = custRes.rows[0];
  if (customer.customer_status === 'blocked') {
    throw new AccountingError(409, `Customer ${customer.company_name} is blocked and cannot receive recurring schedules`, 'CUSTOMER_BLOCKED');
  }
  if (customer.customer_status === 'inactive') {
    throw new AccountingError(409, `Customer ${customer.company_name} is inactive and cannot receive recurring schedules`, 'CUSTOMER_INACTIVE');
  }

  const taxRate6 = parseDecimal6(input.taxRate ?? 0);
  const requiresApproval = Boolean(input.requiresApproval);
  const autoPost = input.autoPost !== undefined ? Boolean(input.autoPost) : !requiresApproval;

  // Validate credit limit at creation against one invoice cycle
  if (customer.credit_limit !== null) {
    const { roundingMode: recRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
    const calc = computeDocumentDiscountsAndTotals({
      lines: input.lines.map(l => ({
        foreignAmount4: multiplyQty6ByRate4(parseDecimal6(l.quantity), parseDecimal4(l.rate), recRoundingMode),
        taxable: l.taxable !== false,
      })),
      isTaxExempt: false,
      taxRatePct6: taxRate6,
      roundingMode: recRoundingMode,
    });
    const exposure = await getCustomerCreditExposure(tx, companyId, customerId);
    const limit4 = parseDecimal4(customer.credit_limit);
    if (exposure.exposure4 + calc.total4 > limit4) {
      throw new AccountingError(
        409,
        `Recurring invoice exceeds ${customer.company_name}'s credit limit (${formatDecimal2(limit4)}).`,
        'CREDIT_LIMIT_EXCEEDED'
      );
    }
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO recurring_invoices (
       company_id, customer_id, frequency, start_date, end_date, next_due, tax_rate, notes,
       requires_approval, auto_post, version
     ) VALUES ($1, $2, $3, $4::DATE, $5::DATE, $4::DATE, $6::NUMERIC(9,6), $7, $8, $9, 1)
     RETURNING id`,
    [
      companyId,
      customerId,
      input.frequency,
      startDate,
      input.endDate || null,
      formatDecimal6(taxRate6),
      input.notes?.trim() || null,
      requiresApproval,
      autoPost,
    ]
  );
  const recId = Number(ins.rows[0].id);

  for (let i = 0; i < input.lines.length; i++) {
    const l = input.lines[i];
    await tx.query(
      `INSERT INTO recurring_invoice_lines (
         company_id, recurring_invoice_id, item_id, description, quantity, rate, is_taxable, line_order
       ) VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6), $6::NUMERIC(19,4), $7, $8)`,
      [
        companyId,
        recId,
        l.itemId ? Number(l.itemId) : null,
        String(l.description || '').trim(),
        formatDecimal6(parseDecimal6(l.quantity)),
        formatDecimal4(parseDecimal4(l.rate)),
        l.taxable !== false,
        i + 1,
      ]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'RECURRING_INVOICE_CREATED',
    tableName: 'recurring_invoices',
    recordId: recId,
    newValues: { customerId, frequency: input.frequency, startDate, requiresApproval, autoPost },
  });

  const all = await listRecurringInvoices(tx, companyId);
  return all.find(r => r.id === recId)!;
}

export async function updateRecurringInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  recurringId: number,
  input: {
    version?: number;
    frequency?: 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'annual';
    nextDue?: string;
    endDate?: string | null;
    taxRate?: string | number;
    notes?: string | null;
    requiresApproval?: boolean;
    autoPost?: boolean;
    lines?: InvoiceLineInput[];
  }
) {
  const cur = await tx.query<any>(
    `SELECT * FROM recurring_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, recurringId]
  );
  if (cur.rows.length === 0) throw new AccountingError(404, 'Recurring invoice schedule not found', 'RECURRING_NOT_FOUND');
  const existing = cur.rows[0];
  const curVersion = Number(existing.version ?? 1);
  if (input.version !== undefined && Number(input.version) !== curVersion) {
    throw new AccountingError(
      409,
      `Schedule was modified concurrently (expected version ${input.version}, current ${curVersion}). Refresh and retry.`,
      'VERSION_CONFLICT'
    );
  }

  const nextFreq = input.frequency ?? existing.frequency;
  if (!['weekly', 'biweekly', 'monthly', 'quarterly', 'annual'].includes(nextFreq)) {
    throw new AccountingError(400, 'Invalid recurring frequency');
  }
  const nextDue = input.nextDue ? assertIsoDate(input.nextDue, 'nextDue') : String(existing.next_due).slice(0, 10);
  const nextEnd = input.endDate !== undefined ? (input.endDate ? assertIsoDate(input.endDate, 'endDate') : null) : existing.end_date;
  const nextTaxRate = input.taxRate !== undefined ? formatDecimal6(parseDecimal6(input.taxRate)) : existing.tax_rate;
  const nextNotes = input.notes !== undefined ? input.notes?.trim() || null : existing.notes;
  const nextRequiresApproval = input.requiresApproval !== undefined ? Boolean(input.requiresApproval) : Boolean(existing.requires_approval);
  const nextAutoPost = input.autoPost !== undefined ? Boolean(input.autoPost) : !nextRequiresApproval;

  await tx.query(
    `UPDATE recurring_invoices
        SET frequency = $3,
            next_due = $4::DATE,
            end_date = $5::DATE,
            tax_rate = $6::NUMERIC(9,6),
            notes = $7,
            requires_approval = $8,
            auto_post = $9,
            version = COALESCE(version, 1) + 1,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, recurringId, nextFreq, nextDue, nextEnd, nextTaxRate, nextNotes, nextRequiresApproval, nextAutoPost]
  );

  if (Array.isArray(input.lines)) {
    if (input.lines.length === 0) throw new AccountingError(400, 'At least one recurring line is required');
    await tx.query(`DELETE FROM recurring_invoice_lines WHERE company_id = $1 AND recurring_invoice_id = $2`, [companyId, recurringId]);
    for (let i = 0; i < input.lines.length; i++) {
      const l = input.lines[i];
      await tx.query(
        `INSERT INTO recurring_invoice_lines (
           company_id, recurring_invoice_id, item_id, description, quantity, rate, is_taxable, line_order
         ) VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6), $6::NUMERIC(19,4), $7, $8)`,
        [
          companyId,
          recurringId,
          l.itemId ? Number(l.itemId) : null,
          String(l.description || '').trim(),
          formatDecimal6(parseDecimal6(l.quantity)),
          formatDecimal4(parseDecimal4(l.rate)),
          l.taxable !== false,
          i + 1,
        ]
      );
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'RECURRING_INVOICE_UPDATED',
    tableName: 'recurring_invoices',
    recordId: recurringId,
    oldValues: { frequency: existing.frequency, nextDue: existing.next_due, version: curVersion },
    newValues: { frequency: nextFreq, nextDue, version: curVersion + 1, requiresApproval: nextRequiresApproval },
  });

  const all = await listRecurringInvoices(tx, companyId);
  return all.find(r => r.id === recurringId)!;
}

export async function pauseRecurringInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  recurringId: number,
  version?: number,
  reason?: string | null
) {
  const cur = await tx.query<any>(
    `SELECT id, is_active, paused_at, COALESCE(version, 1) AS version
       FROM recurring_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, recurringId]
  );
  if (cur.rows.length === 0) throw new AccountingError(404, 'Recurring invoice schedule not found', 'RECURRING_NOT_FOUND');
  const existing = cur.rows[0];
  if (version !== undefined && Number(version) !== Number(existing.version)) {
    throw new AccountingError(409, 'Schedule version mismatch', 'VERSION_CONFLICT');
  }
  await tx.query(
    `UPDATE recurring_invoices
        SET is_active = FALSE, paused_at = COALESCE(paused_at, NOW()), version = COALESCE(version, 1) + 1, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, recurringId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'RECURRING_INVOICE_PAUSED',
    tableName: 'recurring_invoices',
    recordId: recurringId,
    newValues: reason?.trim() ? { reason: reason.trim() } : undefined,
  });
  const all = await listRecurringInvoices(tx, companyId);
  return all.find(r => r.id === recurringId)!;
}

export async function resumeRecurringInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  recurringId: number,
  version?: number,
  nextRunDate?: string | null
) {
  const cur = await tx.query<any>(
    `SELECT r.id, COALESCE(r.version, 1) AS version, c.customer_status, c.company_name
       FROM recurring_invoices r
       JOIN customers c ON c.company_id = r.company_id AND c.id = r.customer_id
      WHERE r.company_id = $1 AND r.id = $2 FOR UPDATE OF r`,
    [companyId, recurringId]
  );
  if (cur.rows.length === 0) throw new AccountingError(404, 'Recurring invoice schedule not found', 'RECURRING_NOT_FOUND');
  const existing = cur.rows[0];
  if (version !== undefined && Number(version) !== Number(existing.version)) {
    throw new AccountingError(409, 'Schedule version mismatch', 'VERSION_CONFLICT');
  }
  if (existing.customer_status === 'blocked' || existing.customer_status === 'inactive') {
    throw new AccountingError(409, `Cannot resume schedule while customer ${existing.company_name} is ${existing.customer_status}`, 'CUSTOMER_BLOCKED');
  }
  const validatedNextRunDate =
    nextRunDate !== undefined && nextRunDate !== null && String(nextRunDate).trim() !== ''
      ? assertIsoDate(String(nextRunDate).trim(), 'nextRunDate')
      : null;
  if (validatedNextRunDate) {
    await tx.query(
      `UPDATE recurring_invoices
          SET is_active = TRUE, paused_at = NULL, next_due = $3::DATE,
              version = COALESCE(version, 1) + 1, updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, recurringId, validatedNextRunDate]
    );
  } else {
    await tx.query(
      `UPDATE recurring_invoices
          SET is_active = TRUE, paused_at = NULL, version = COALESCE(version, 1) + 1, updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, recurringId]
    );
  }
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'RECURRING_INVOICE_RESUMED',
    tableName: 'recurring_invoices',
    recordId: recurringId,
    newValues: validatedNextRunDate ? { nextRunDate: validatedNextRunDate } : undefined,
  });
  const all = await listRecurringInvoices(tx, companyId);
  return all.find(r => r.id === recurringId)!;
}

export async function deleteRecurringInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  recurringId: number
) {
  const cur = await tx.query<{ id: number; customer_id: number }>(
    `SELECT id, customer_id FROM recurring_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, recurringId]
  );
  if (cur.rows.length === 0) throw new AccountingError(404, 'Recurring invoice schedule not found', 'RECURRING_NOT_FOUND');
  await tx.query(`DELETE FROM recurring_invoices WHERE company_id = $1 AND id = $2`, [companyId, recurringId]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'RECURRING_INVOICE_DELETED',
    tableName: 'recurring_invoices',
    recordId: recurringId,
    oldValues: { customerId: Number(cur.rows[0].customer_id) },
  });
  return { deleted: true, id: recurringId };
}

export async function listRecurringInvoiceRuns(
  tx: Transaction,
  companyId: number,
  recurringId?: number,
  limit = 50
) {
  const res = await tx.query<any>(
    `SELECT rir.id, rir.recurring_invoice_id, rir.run_date::text, rir.scheduled_due_date::text,
            rir.status, rir.generated_invoice_id, i.invoice_number, rir.approval_request_id,
            rir.error_code, rir.error_message, rir.skip_reason, rir.created_at::text
       FROM recurring_invoice_runs rir
       LEFT JOIN invoices i ON i.company_id = rir.company_id AND i.id = rir.generated_invoice_id
      WHERE rir.company_id = $1 ${recurringId ? 'AND rir.recurring_invoice_id = $2' : ''}
      ORDER BY rir.created_at DESC, rir.id DESC
      LIMIT $${recurringId ? 3 : 2}`,
    recurringId ? [companyId, recurringId, limit] : [companyId, limit]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    recurringInvoiceId: Number(r.recurring_invoice_id),
    runDate: r.run_date,
    scheduledDueDate: r.scheduled_due_date,
    status: r.status,
    generatedInvoiceId: r.generated_invoice_id !== null ? Number(r.generated_invoice_id) : null,
    invoiceNumber: r.invoice_number || null,
    approvalRequestId: r.approval_request_id !== null ? Number(r.approval_request_id) : null,
    errorCode: r.error_code || null,
    errorMessage: r.error_message || null,
    skipReason: r.skip_reason || null,
    createdAt: r.created_at,
  }));
}

export async function runDueRecurringInvoices(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  asOfDate?: string,
  options: { skipAttemptedToday?: boolean } = {}
) {
  const runDate = asOfDate ? assertIsoDate(asOfDate, 'asOfDate') : todayIsoDate();
  const skipFilter = options.skipAttemptedToday
    ? `AND NOT EXISTS (
         SELECT 1 FROM recurring_invoice_runs rir
          WHERE rir.company_id = r.company_id
            AND rir.recurring_invoice_id = r.id
            AND rir.run_date = $2::DATE
            AND rir.status IN ('skipped', 'failed', 'pending_approval')
       )`
    : '';
  const dueRes = await tx.query<{
    id: number;
    customer_id: number;
    customer_name: string;
    customer_status: string;
    credit_limit: string | null;
    frequency: 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'annual';
    next_due: string;
    end_date: string | null;
    tax_rate: string;
    notes: string | null;
    requires_approval: boolean;
    auto_post: boolean;
  }>(
    `SELECT r.id, r.customer_id, c.company_name AS customer_name, c.customer_status, c.credit_limit::text,
            r.frequency, r.next_due::text, r.end_date::text, r.tax_rate::text, r.notes,
            COALESCE(r.requires_approval, FALSE) AS requires_approval,
            COALESCE(r.auto_post, TRUE) AS auto_post
       FROM recurring_invoices r
       JOIN customers c ON c.company_id = r.company_id AND c.id = r.customer_id
      WHERE r.company_id = $1
        AND r.is_active = TRUE
        AND r.paused_at IS NULL
        AND r.next_due <= $2::DATE
        ${skipFilter}
      ORDER BY r.next_due ASC, r.id ASC
      FOR UPDATE OF r`,
    [companyId, runDate]
  );

  const generatedInvoices: any[] = [];
  const results: Array<{
    recurringInvoiceId: number;
    customerId: number;
    customerName: string;
    scheduledDueDate: string;
    status: 'generated' | 'skipped' | 'failed' | 'pending_approval';
    invoiceId?: number;
    invoiceNumber?: string;
    approvalRequestId?: number;
    reason?: string;
    errorCode?: string;
  }> = [];

  for (const rec of dueRes.rows) {
    const recId = Number(rec.id);
    const spName = `sp_rec_${recId}`;
    const linesRes = await tx.query<{
      item_id: number | null;
      description: string;
      quantity: string;
      rate: string;
      is_taxable: boolean;
    }>(
      `SELECT item_id, description, quantity::text, rate::text, is_taxable
         FROM recurring_invoice_lines
        WHERE company_id = $1 AND recurring_invoice_id = $2
        ORDER BY line_order ASC`,
      [companyId, recId]
    );

    if (rec.customer_status === 'blocked' || rec.customer_status === 'inactive') {
      const reason = `Skipped: customer "${rec.customer_name}" is ${rec.customer_status}`;
      await tx.query(
        `INSERT INTO recurring_invoice_runs (
           company_id, recurring_invoice_id, run_date, scheduled_due_date, status, skip_reason
         ) VALUES ($1, $2, $3::DATE, $4::DATE, 'skipped', $5)`,
        [companyId, recId, runDate, rec.next_due, reason]
      );
      await tx.query(
        `UPDATE recurring_invoices
            SET last_run_status = 'skipped', last_run_error = $3, updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, recId, reason]
      );
      results.push({
        recurringInvoiceId: recId,
        customerId: Number(rec.customer_id),
        customerName: rec.customer_name,
        scheduledDueDate: rec.next_due,
        status: 'skipped',
        reason,
        errorCode: rec.customer_status === 'blocked' ? 'CUSTOMER_BLOCKED' : 'CUSTOMER_INACTIVE',
      });
      continue;
    }

    if (rec.requires_approval) {
      const approvalIdemKey = `rec-inv-approval-${companyId}-${recId}-${rec.next_due}`;
      const existingReqRes = await tx.query<{ id: number; status: string; consumed_at: string | null }>(
        `SELECT id, status, consumed_at::text
           FROM approval_requests
          WHERE company_id = $1 AND action_type = 'invoice' AND idempotency_key = $2
          LIMIT 1`,
        [companyId, approvalIdemKey]
      );
      const existingReq = existingReqRes.rows[0];
      if (!existingReq) {
        const { roundingMode: runRecRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
        const calc = computeDocumentDiscountsAndTotals({
          lines: linesRes.rows.map(l => ({
            foreignAmount4: multiplyQty6ByRate4(parseDecimal6(l.quantity), parseDecimal4(l.rate), runRecRoundingMode),
            taxable: Boolean(l.is_taxable),
          })),
          isTaxExempt: false,
          taxRatePct6: parseDecimal6(rec.tax_rate ?? 0),
          roundingMode: runRecRoundingMode,
        });
        const payload = {
          recurringInvoiceId: recId,
          customerId: Number(rec.customer_id),
          invoiceDate: rec.next_due,
          lines: linesRes.rows,
        };
        const reqIns = await tx.query<{ id: number }>(
          `INSERT INTO approval_requests (
             company_id, action_type, entity_type, entity_id, business_date, amount, status,
             requested_by, payload_json, payload_hash, idempotency_key
           ) VALUES ($1, 'invoice', 'recurring_invoice', $2, $3::DATE, $4::NUMERIC(19,4), 'pending', $5, $6::JSONB, $7, $8)
           RETURNING id`,
          [
            companyId,
            recId,
            rec.next_due,
            formatDecimal4(calc.total4),
            actor.userId,
            JSON.stringify(payload),
            approvalIdemKey,
            approvalIdemKey,
          ]
        );
        const approvalRequestId = Number(reqIns.rows[0].id);
        await tx.query(
          `INSERT INTO recurring_invoice_runs (
             company_id, recurring_invoice_id, run_date, scheduled_due_date, status, approval_request_id, skip_reason
           ) VALUES ($1, $2, $3::DATE, $4::DATE, 'pending_approval', $5, 'Awaiting approval before posting')`,
          [companyId, recId, runDate, rec.next_due, approvalRequestId]
        );
        await tx.query(
          `UPDATE recurring_invoices SET last_run_status = 'pending_approval', last_run_error = NULL, updated_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, recId]
        );
        results.push({
          recurringInvoiceId: recId,
          customerId: Number(rec.customer_id),
          customerName: rec.customer_name,
          scheduledDueDate: rec.next_due,
          status: 'pending_approval',
          approvalRequestId,
          reason: 'Awaiting approval before posting',
        });
        continue;
      } else if (existingReq.status === 'pending') {
        const approvalRequestId = Number(existingReq.id);
        await tx.query(
          `INSERT INTO recurring_invoice_runs (
             company_id, recurring_invoice_id, run_date, scheduled_due_date, status, approval_request_id, skip_reason
           ) VALUES ($1, $2, $3::DATE, $4::DATE, 'pending_approval', $5, 'Awaiting approval before posting')`,
          [companyId, recId, runDate, rec.next_due, approvalRequestId]
        );
        results.push({
          recurringInvoiceId: recId,
          customerId: Number(rec.customer_id),
          customerName: rec.customer_name,
          scheduledDueDate: rec.next_due,
          status: 'pending_approval',
          approvalRequestId,
          reason: 'Awaiting approval before posting',
        });
        continue;
      } else if (existingReq.status === 'rejected' || existingReq.status === 'cancelled') {
        const reason = `Approval request #${existingReq.id} was ${existingReq.status}`;
        await tx.query(
          `INSERT INTO recurring_invoice_runs (
             company_id, recurring_invoice_id, run_date, scheduled_due_date, status, approval_request_id, skip_reason
           ) VALUES ($1, $2, $3::DATE, $4::DATE, 'skipped', $5, $6)`,
          [companyId, recId, runDate, rec.next_due, Number(existingReq.id), reason]
        );
        results.push({
          recurringInvoiceId: recId,
          customerId: Number(rec.customer_id),
          customerName: rec.customer_name,
          scheduledDueDate: rec.next_due,
          status: 'skipped',
          approvalRequestId: Number(existingReq.id),
          reason,
        });
        continue;
      }
      // If approved & unconsumed, proceed to generate invoice below and mark approval consumed
    }

    await tx.query(`SAVEPOINT ${spName}`);
    try {
      const created = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
        customerId: Number(rec.customer_id),
        invoiceDate: rec.next_due,
        taxRate: rec.tax_rate,
        notes: rec.notes || `Auto-generated recurring invoice (${rec.frequency})`,
        idempotencyKey: `rec-inv-${companyId}-${recId}-${rec.next_due}`,
        lines: linesRes.rows.map(l => ({
          itemId: l.item_id !== null ? Number(l.item_id) : null,
          description: l.description,
          quantity: l.quantity,
          rate: l.rate,
          taxable: l.is_taxable,
        })),
      });
      await tx.query(`RELEASE SAVEPOINT ${spName}`);

      generatedInvoices.push(created.invoice);
      const nextDue = advanceRecurringDate(rec.next_due, rec.frequency);
      const keepActive = !rec.end_date || nextDue <= rec.end_date;

      if (rec.requires_approval) {
        await tx.query(
          `UPDATE approval_requests
              SET consumed_at = NOW(), consumed_by = $3, entity_id = $4
            WHERE company_id = $1 AND idempotency_key = $2 AND consumed_at IS NULL`,
          [companyId, `rec-inv-approval-${companyId}-${recId}-${rec.next_due}`, actor.userId, created.invoice.id]
        );
      }

      await tx.query(
        `UPDATE recurring_invoices
            SET last_generated_date = $3::DATE,
                next_due = $4::DATE,
                generated_count = generated_count + 1,
                is_active = $5,
                last_run_status = 'generated',
                last_run_error = NULL,
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, recId, rec.next_due, nextDue, keepActive]
      );
      await tx.query(
        `INSERT INTO recurring_invoice_runs (
           company_id, recurring_invoice_id, run_date, scheduled_due_date, status, generated_invoice_id
         ) VALUES ($1, $2, $3::DATE, $4::DATE, 'generated', $5)`,
        [companyId, recId, runDate, rec.next_due, created.invoice.id]
      );
      results.push({
        recurringInvoiceId: recId,
        customerId: Number(rec.customer_id),
        customerName: rec.customer_name,
        scheduledDueDate: rec.next_due,
        status: 'generated',
        invoiceId: created.invoice.id,
        invoiceNumber: created.invoice.invoiceNumber,
      });
    } catch (err: any) {
      await tx.query(`ROLLBACK TO SAVEPOINT ${spName}`);
      await tx.query(`RELEASE SAVEPOINT ${spName}`);
      const errCode = err instanceof AccountingError ? err.code : err?.code || 'RECURRING_RUN_ERROR';
      const errMsg = err?.message || String(err);
      const isSkip = ['CREDIT_LIMIT_EXCEEDED', 'CUSTOMER_BLOCKED', 'CUSTOMER_INACTIVE'].includes(errCode);
      const runStatus = isSkip ? 'skipped' : 'failed';
      await tx.query(
        `INSERT INTO recurring_invoice_runs (
           company_id, recurring_invoice_id, run_date, scheduled_due_date, status, error_code, error_message, skip_reason
         ) VALUES ($1, $2, $3::DATE, $4::DATE, $5, $6, $7, $8)`,
        [companyId, recId, runDate, rec.next_due, runStatus, errCode, errMsg, isSkip ? errMsg : null]
      );
      await tx.query(
        `UPDATE recurring_invoices
            SET last_run_status = $3, last_run_error = $4, updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, recId, runStatus, errMsg]
      );
      results.push({
        recurringInvoiceId: recId,
        customerId: Number(rec.customer_id),
        customerName: rec.customer_name,
        scheduledDueDate: rec.next_due,
        status: runStatus,
        reason: errMsg,
        errorCode: errCode,
      });
    }
  }

  return {
    runDate,
    generatedCount: generatedInvoices.length,
    skippedCount: results.filter(r => r.status === 'skipped').length,
    failedCount: results.filter(r => r.status === 'failed').length,
    pendingApprovalCount: results.filter(r => r.status === 'pending_approval').length,
    invoices: generatedInvoices,
    results,
  };
}

export async function listCommunicationsAndReminders(tx: Transaction, companyId: number) {
  const [rules, reminders, templates, messages, emails] = await Promise.all([
    tx.query<any>(
      `SELECT id, days_from_due, enabled, subject, body FROM invoice_reminder_rules WHERE company_id = $1 ORDER BY days_from_due ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT r.id, r.invoice_id, i.invoice_number, c.company_name AS customer_name, r.recipient,
              r.status, r.days_from_due, r.balance_due::text, r.sent_at::text
         FROM invoice_reminders r
         JOIN invoices i ON i.company_id = r.company_id AND i.id = r.invoice_id
         JOIN customers c ON c.company_id = r.company_id AND c.id = r.customer_id
        WHERE r.company_id = $1
        ORDER BY r.sent_at DESC LIMIT 100`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, kind, subject, body, is_default FROM email_templates WHERE company_id = $1 ORDER BY id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, name, kind, body FROM invoice_messages WHERE company_id = $1 ORDER BY id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, recipient, subject, entity_type, entity_id, status, attempts, last_error,
              next_attempt_at::text AS next_attempt_at, sent_at::text
         FROM email_log WHERE company_id = $1 ORDER BY sent_at DESC LIMIT 100`,
      [companyId]
    ),
  ]);

  return {
    reminderRules: rules.rows.map(r => ({
      id: Number(r.id),
      daysFromDue: Number(r.days_from_due),
      enabled: Boolean(r.enabled),
      subject: r.subject,
      body: r.body,
    })),
    remindersSent: reminders.rows.map(r => ({
      id: Number(r.id),
      invoiceId: Number(r.invoice_id),
      invoiceNumber: r.invoice_number,
      customerName: r.customer_name,
      recipient: r.recipient,
      status: r.status,
      daysFromDue: Number(r.days_from_due),
      balanceDue: toMoneyNumber(parseDecimal4(r.balance_due)),
      sentAt: r.sent_at,
    })),
    emailTemplates: templates.rows.map(t => ({
      id: Number(t.id),
      kind: t.kind,
      subject: t.subject,
      body: t.body,
      isDefault: Boolean(t.is_default),
    })),
    invoiceMessages: messages.rows.map(m => ({
      id: Number(m.id),
      name: m.name,
      kind: m.kind,
      body: m.body,
    })),
    emailLog: emails.rows.map(e => ({
      id: Number(e.id),
      recipient: e.recipient,
      subject: e.subject,
      entityType: e.entity_type,
      entityId: e.entity_id !== null ? Number(e.entity_id) : null,
      status: e.status,
      attempts: Number(e.attempts ?? 0),
      lastError: e.last_error ? String(e.last_error) : null,
      nextAttemptAt: e.next_attempt_at ? String(e.next_attempt_at) : null,
      sentAt: e.sent_at,
    })),
  };
}

export async function dispatchInvoiceReminder(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { invoiceId: number; ruleId?: number | null; recipient?: string; subject?: string }
) {
  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    customer_id: number;
    due_date: string;
    balance_due: string;
    email: string | null;
    company_name: string;
    do_not_contact: boolean;
    phone: string | null;
  }>(
    `SELECT i.id, i.invoice_number, i.customer_id, i.due_date::text, i.balance_due::text,
            c.email, c.company_name, c.do_not_contact, c.phone
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       WHERE i.company_id = $1 AND i.id = $2 LIMIT 1`,
    [companyId, Number(input.invoiceId)]
  );
  if (invRes.rows.length === 0) throw new AccountingError(404, 'Invoice not found');
  const inv = invRes.rows[0];
  if (inv.do_not_contact) {
    throw new AccountingError(422, 'Customer has opted out of reminders (do not contact)', 'CUSTOMER_DO_NOT_CONTACT');
  }
  let recipient = (input.recipient?.trim() || '').trim();
  let subject = input.subject?.trim() || `Payment Reminder: ${inv.invoice_number}`;

  const daysRes = await tx.query<{ diff: number }>(
    `SELECT (CURRENT_DATE - $1::DATE)::INTEGER AS diff`,
    [inv.due_date]
  );
  const daysFromDue = Number(daysRes.rows[0]?.diff || 0);
  const balanceDue = toMoneyNumber(parseDecimal4(inv.balance_due));

  // De-duplicate: do not send twice within 24h for the same invoice.
  const recent = await tx.query<{ id: number }>(
    `SELECT id FROM invoice_reminders
      WHERE company_id = $1 AND invoice_id = $2 AND status IN ('sent','pending')
        AND sent_at > NOW() - INTERVAL '24 hours'
      LIMIT 1`,
    [companyId, inv.id]
  );
  if (recent.rows.length > 0) {
    return { id: Number(recent.rows[0].id), invoiceId: inv.id, invoiceNumber: inv.invoice_number, customerName: inv.company_name, recipient, daysFromDue, balanceDue, status: 'sent', skipped: true };
  }

  // Resolve the reminder rule (explicit, else the enabled rule matching days_from_due).
  let ruleId: number | null = input.ruleId ? Number(input.ruleId) : null;
  let channel = 'whatsapp';
  let body =
    `Dear ${inv.company_name},\n\nThis is a payment reminder for invoice ${inv.invoice_number} with an outstanding balance of ${balanceDue} due ${inv.due_date}.\n\nPlease arrange payment at your earliest convenience.\n\nThank you.`;
  if (ruleId) {
    const rule = await tx.query<{ subject: string; body: string; channel: string }>(
      `SELECT subject, body, channel FROM invoice_reminder_rules WHERE company_id = $1 AND id = $2 AND enabled = TRUE LIMIT 1`,
      [companyId, ruleId]
    );
    if (rule.rows.length) {
      subject = rule.rows[0].subject;
      body = rule.rows[0].body;
      channel = rule.rows[0].channel || 'whatsapp';
    } else {
      ruleId = null;
    }
  } else {
    const rule = await tx.query<{ id: number; subject: string; body: string; channel: string }>(
      `SELECT id, subject, body, channel FROM invoice_reminder_rules
        WHERE company_id = $1 AND enabled = TRUE AND days_from_due = $2
        ORDER BY id LIMIT 1`,
      [companyId, daysFromDue]
    );
    if (rule.rows.length) {
      ruleId = Number(rule.rows[0].id);
      subject = rule.rows[0].subject;
      body = rule.rows[0].body;
      channel = rule.rows[0].channel || 'whatsapp';
    }
  }

  if (channel === 'whatsapp') {
    recipient = (recipient || inv.phone || '').trim();
    if (!recipient) {
      throw new AccountingError(422, 'Customer has no phone number; add one before sending a WhatsApp reminder', 'CUSTOMER_PHONE_REQUIRED');
    }
    const remIns = await tx.query<{ id: number }>(
      `INSERT INTO invoice_reminders (
         company_id, invoice_id, rule_id, customer_id, recipient, status, days_from_due, balance_due
       ) VALUES ($1, $2, $3, $4, $5, 'sent', $6, $7::NUMERIC(19,4))
       RETURNING id`,
      [companyId, inv.id, ruleId, inv.customer_id, recipient, daysFromDue, inv.balance_due]
    );
    // Enqueue the WhatsApp message; the communications dispatcher sends it.
    await queueMessage(tx, companyId, { channel: 'whatsapp', recipient, body });
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'INVOICE_REMINDER_SENT',
      tableName: 'invoice_reminders',
      recordId: Number(remIns.rows[0].id),
      newValues: { invoiceNumber: inv.invoice_number, recipient, channel: 'whatsapp', daysFromDue, ruleId },
    });
    return { id: Number(remIns.rows[0].id), invoiceId: inv.id, invoiceNumber: inv.invoice_number, customerName: inv.company_name, recipient, daysFromDue, balanceDue, status: 'sent' };
  }

  // Email channel.
  recipient = (recipient || inv.email || '').trim();
  if (!recipient) {
    throw new AccountingError(422, 'Customer has no email address; add one before sending an email reminder', 'CUSTOMER_EMAIL_REQUIRED');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new AccountingError(422, 'Invalid recipient email address', 'INVALID_EMAIL');
  }

  const remIns = await tx.query<{ id: number }>(
    `INSERT INTO invoice_reminders (
       company_id, invoice_id, rule_id, customer_id, recipient, status, days_from_due, balance_due
     ) VALUES ($1, $2, $3, $4, $5, 'sent', $6, $7::NUMERIC(19,4))
     RETURNING id`,
    [companyId, inv.id, ruleId, inv.customer_id, recipient, daysFromDue, inv.balance_due]
  );
  // Enqueue for the nodemailer dispatcher (scheduler.ts) — it sets sent/failed + attempts.
  await tx.query(
    `INSERT INTO email_log (company_id, recipient, subject, body, entity_type, entity_id, status, sent_by, attempts)
     VALUES ($1, $2, $3, $4, 'invoice', $5, 'queued', $6, 0)`,
    [companyId, recipient, subject, body, inv.id, actor.userId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVOICE_REMINDER_SENT',
    tableName: 'invoice_reminders',
    recordId: Number(remIns.rows[0].id),
    newValues: { invoiceNumber: inv.invoice_number, recipient, daysFromDue, ruleId },
  });

  return {
    id: Number(remIns.rows[0].id),
    invoiceId: inv.id,
    invoiceNumber: inv.invoice_number,
    customerName: inv.company_name,
    recipient,
    daysFromDue,
    balanceDue,
    status: 'sent',
  };
}

export async function createReminderRule(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { daysFromDue: number; subject: string; body: string; enabled?: boolean; channel?: string }
): Promise<any> {
  const days = Number(input.daysFromDue);
  if (!Number.isInteger(days)) throw new AccountingError(400, 'daysFromDue must be an integer', 'INVALID_RULE_DAYS');
  const subject = String(input.subject || '').trim();
  const body = String(input.body || '').trim();
  if (!subject || !body) throw new AccountingError(400, 'Subject and body are required', 'RULE_FIELDS_REQUIRED');
  const channel = input.channel === 'email' ? 'email' : 'whatsapp';
  const r = await tx.query<{ id: number; days_from_due: number; enabled: boolean; subject: string; body: string; channel: string }>(
    `INSERT INTO invoice_reminder_rules (company_id, days_from_due, enabled, subject, body, channel)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, days_from_due, enabled, subject, body, channel`,
    [companyId, days, input.enabled !== false, subject, body, channel]
  );
  await writeAuditLog(tx, { companyId, actorUserId: actor.userId, actorUsername: actor.username, action: 'REMINDER_RULE_CREATED', tableName: 'invoice_reminder_rules', recordId: Number(r.rows[0].id), newValues: { daysFromDue: days } });
  return r.rows[0];
}

export async function deleteReminderRule(tx: Transaction, companyId: number, actor: ActorContext, ruleId: number): Promise<void> {
  await tx.query(`DELETE FROM invoice_reminder_rules WHERE company_id = $1 AND id = $2`, [companyId, ruleId]);
  await writeAuditLog(tx, { companyId, actorUserId: actor.userId, actorUsername: actor.username, action: 'REMINDER_RULE_DELETED', tableName: 'invoice_reminder_rules', recordId: ruleId });
}

/** Send due reminders for all open invoices that match an enabled rule and have no recent reminder. */
export async function processDueReminders(
  tx: Transaction,
  companyId: number,
  actor: ActorContext
): Promise<{ processed: number; sent: number; skipped: number }> {
  const due = await tx.query<{ id: number }>(
    `SELECT i.id FROM invoices i
      WHERE i.company_id = $1 AND i.status NOT IN ('paid','voided','cancelled')
        AND i.balance_due > 0 AND i.due_date IS NOT NULL
        AND i.due_date <= CURRENT_DATE
        AND NOT EXISTS (
          SELECT 1 FROM invoice_reminders r
           WHERE r.company_id = i.company_id AND r.invoice_id = i.id
             AND r.status IN ('sent','pending') AND r.sent_at > NOW() - INTERVAL '24 hours'
        )`,
    [companyId]
  );
  let sent = 0;
  let skipped = 0;
  for (const row of due.rows) {
    try {
      const r = await dispatchInvoiceReminder(tx, companyId, actor, { invoiceId: Number(row.id) });
      if ((r as any).skipped) skipped++;
      else sent++;
    } catch {
      skipped++;
    }
  }
  return { processed: due.rows.length, sent, skipped };
}


// ─── Pro-ERP AR Action Menu Services: Deposits, Write-offs, Disputes ───────

export async function applyDepositToInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { invoiceId: number; amount: string | number; sourceType?: 'prepayment' | 'wallet' | 'deposit'; idempotencyKey?: string | null }
): Promise<{ invoiceId: number; allocatedAmount: string; remainingBalance: string; status: string; journalTxnId: number; idempotentReplay?: boolean }> {
  const route = 'invoice_apply_deposit';
  const idemPayload = {
    invoiceId: Number(input.invoiceId),
    amount: formatDecimal4(parseDecimal4(String(input.amount ?? 0))),
    sourceType: input.sourceType || 'deposit',
  };
  const idem = await checkRouteIdempotency<any>(tx, companyId, route, input.idempotencyKey, idemPayload);
  if (idem.hit) return { ...idem.response, idempotentReplay: true };
  const invRes = await tx.query<{
    id: number;
    customer_id: number;
    invoice_number: string;
    balance_due: string;
    amount_paid: string;
    deposit_applied_amount: string;
    status: string;
  }>(
    `SELECT id, customer_id, invoice_number, balance_due::text, amount_paid::text,
            COALESCE(deposit_applied_amount, 0)::text AS deposit_applied_amount, status
       FROM invoices
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, input.invoiceId]
  );
  if (!invRes.rows.length) {
    throw new AccountingError(404, `Invoice ${input.invoiceId} not found`, 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  if (['draft', 'voided', 'paid'].includes(inv.status)) {
    throw new AccountingError(422, `Cannot apply deposit to ${inv.status} invoice`, 'INVALID_INVOICE_STATUS');
  }

  const allocAmount4 = parseDecimal4(String(input.amount));
  if (allocAmount4 <= 0n) {
    throw new AccountingError(400, 'Deposit allocation amount must be greater than zero', 'INVALID_AMOUNT');
  }
  const currentBalance4 = parseDecimal4(inv.balance_due);
  if (allocAmount4 > currentBalance4) {
    throw new AccountingError(400, `Allocation amount (${formatDecimal4(allocAmount4)}) exceeds balance due (${formatDecimal4(currentBalance4)})`, 'ALLOCATION_EXCEEDS_BALANCE');
  }

  const ctx = await resolveCommercialContext(tx, companyId, actor);

  const depAcctRes = await tx.query<{ id: number }>(
    `SELECT id
       FROM accounts
      WHERE company_id = $1
        AND is_active = TRUE
        AND account_type IN ('OtherCurrentLiability', 'CurrentLiability')
        AND COALESCE(code, '') NOT IN ('2050', '2310', '2320')
        AND (
          code = '2300'
          OR LOWER(COALESCE(name, '')) LIKE '%customer advance%'
          OR LOWER(COALESCE(name, '')) LIKE '%unearned%'
          OR LOWER(COALESCE(name, '')) LIKE '%customer deposit%'
          OR LOWER(COALESCE(name, '')) LIKE '%prepayment%'
          OR LOWER(COALESCE(name, '')) LIKE '%retainer%'
        )
      ORDER BY CASE WHEN code = '2300' THEN 0 ELSE 1 END, code ASC
      LIMIT 1`,
    [companyId]
  );
  const depositAccountId = depAcctRes.rows[0]?.id;
  if (!depositAccountId) {
    throw new AccountingError(
      400,
      'No customer deposit/unearned revenue liability account found (expected 2300 or named customer advance/unearned/deposit/prepayment account)',
      'MISSING_DEPOSIT_LIABILITY_ACCOUNT'
    );
  }

  // The deposit liability must actually be funded: it needs a positive credit
  // balance before we can draw it down. This prevents "applying" a deposit that
  // was never received (which would debit the liability into an overdraft).
  const fundedRes = await tx.query<{ bal: string }>(
    `SELECT COALESCE(SUM(credit - debit), 0)::text AS bal
       FROM journal_lines
      WHERE company_id = $1 AND account_id = $2`,
    [companyId, depositAccountId]
  );
  if (parseDecimal4(fundedRes.rows[0]?.bal || '0') <= 0n) {
    throw new AccountingError(
      409,
      'The customer deposit/unearned liability has no funded balance to apply',
      'NO_FUNDED_DEPOSIT'
    );
  }

  const today = todayIsoDate();
  const journal = await postJournalEntry(tx, companyId, actor, {
    txnDate: today,
    description: `Customer Deposit Applied to Invoice #${inv.invoice_number}`,
    reference: inv.invoice_number,
    sourceType: 'payment',
    sourceId: inv.id,
    idempotencyKey: input.idempotencyKey ? `${String(input.idempotencyKey).trim().slice(0, 100)}:je` : undefined,
    lines: [
      {
        accountId: depositAccountId,
        debit: formatDecimal4(allocAmount4),
        credit: '0.0000',
        description: `Deposit applied to #${inv.invoice_number}`,
        partyType: 'customer',
        partyId: inv.customer_id,
      },
      {
        accountId: ctx.ar1100,
        debit: '0.0000',
        credit: formatDecimal4(allocAmount4),
        description: `AR offset from deposit #${inv.invoice_number}`,
        partyType: 'customer',
        partyId: inv.customer_id,
      },
    ],
  });

  const newBalance4 = currentBalance4 - allocAmount4;
  const newAmountPaid4 = parseDecimal4(inv.amount_paid) + allocAmount4;
  const newDepositApplied4 = parseDecimal4(inv.deposit_applied_amount) + allocAmount4;
  const newStatus = newBalance4 === 0n ? 'paid' : 'partial';

  await tx.query(
    `UPDATE invoices
        SET balance_due = $3::NUMERIC(19,4),
            amount_paid = $4::NUMERIC(19,4),
            deposit_applied_amount = $5::NUMERIC(19,4),
            status = $6
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      inv.id,
      formatDecimal4(newBalance4),
      formatDecimal4(newAmountPaid4),
      formatDecimal4(newDepositApplied4),
      newStatus,
    ]
  );

  await tx.query(
    `INSERT INTO customer_deposit_allocations (company_id, customer_id, invoice_id, amount, source_type)
     VALUES ($1, $2, $3, $4::NUMERIC(19,4), $5)`,
    [companyId, inv.customer_id, inv.id, formatDecimal4(allocAmount4), input.sourceType || 'deposit']
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVOICE_DEPOSIT_APPLIED',
    tableName: 'invoices',
    recordId: inv.id,
    newValues: { invoiceNumber: inv.invoice_number, allocatedAmount: formatDecimal4(allocAmount4), newBalance: formatDecimal4(newBalance4) },
  });

  if (newBalance4 === 0n) {
    await tryQualifyAndAwardInvoiceReferral(tx, companyId, actor, inv.id);
  }

  const result = {
    invoiceId: inv.id,
    allocatedAmount: formatDecimal4(allocAmount4),
    remainingBalance: formatDecimal4(newBalance4),
    status: newStatus,
    journalTxnId: journal.transaction.id,
  };
  await saveRouteIdempotency(tx, companyId, route, input.idempotencyKey, idem.payloadHash, 200, result, actor.userId);
  return result;
}

export async function writeOffInvoiceBalance(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { invoiceId: number; amount: string | number; reason: string; expenseAccountId?: number; idempotencyKey?: string | null }
): Promise<{ invoiceId: number; writtenOffAmount: string; remainingBalance: string; status: string; journalTxnId: number; idempotentReplay?: boolean }> {
  const route = 'invoice_write_off';
  const idemPayload = {
    invoiceId: Number(input.invoiceId),
    amount: formatDecimal4(parseDecimal4(String(input.amount ?? 0))),
    reason: String(input.reason || '').trim(),
    expenseAccountId: input.expenseAccountId ? Number(input.expenseAccountId) : null,
  };
  const idem = await checkRouteIdempotency<any>(tx, companyId, route, input.idempotencyKey, idemPayload);
  if (idem.hit) return { ...idem.response, idempotentReplay: true };
  const invRes = await tx.query<{
    id: number;
    customer_id: number;
    invoice_number: string;
    balance_due: string;
    amount_paid: string;
    write_off_amount: string;
    status: string;
  }>(
    `SELECT id, customer_id, invoice_number, balance_due::text,
            amount_paid::text,
            COALESCE(write_off_amount, 0)::text AS write_off_amount, status
       FROM invoices
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, input.invoiceId]
  );
  if (!invRes.rows.length) {
    throw new AccountingError(404, `Invoice ${input.invoiceId} not found`, 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  if (['draft', 'voided', 'paid'].includes(inv.status)) {
    throw new AccountingError(422, `Cannot write off balance on ${inv.status} invoice`, 'INVALID_INVOICE_STATUS');
  }
  if (!hasPermission(actor.role, 'invoices:writeoff')) {
    throw new AccountingError(403, 'You do not have permission to write off invoice balances', 'FORBIDDEN');
  }

  const writeOff4 = parseDecimal4(String(input.amount));
  if (writeOff4 <= 0n) {
    throw new AccountingError(400, 'Write-off amount must be greater than zero', 'INVALID_AMOUNT');
  }
  const currentBalance4 = parseDecimal4(inv.balance_due);
  if (writeOff4 > currentBalance4) {
    throw new AccountingError(400, `Write-off amount (${formatDecimal4(writeOff4)}) exceeds balance due (${formatDecimal4(currentBalance4)})`, 'WRITE_OFF_EXCEEDS_BALANCE');
  }

  const ctx = await resolveCommercialContext(tx, companyId, actor);

  let expAccountId = input.expenseAccountId ? Number(input.expenseAccountId) : null;
  if (expAccountId) {
    const expCheck = await tx.query<{ id: number }>(
      `SELECT id
         FROM accounts
        WHERE company_id = $1 AND id = $2 AND is_active = TRUE
          AND account_type IN ('Expense', 'OtherExpense', 'CostOfGoodsSold')
        LIMIT 1`,
      [companyId, expAccountId]
    );
    if (expCheck.rows.length === 0) {
      throw new AccountingError(400, 'expenseAccountId must be an active expense account', 'INVALID_EXPENSE_ACCOUNT');
    }
  } else {
    const expRes = await tx.query<{ id: number }>(
      `SELECT id
         FROM accounts
        WHERE company_id = $1 AND is_active = TRUE
          AND account_type IN ('Expense', 'OtherExpense', 'CostOfGoodsSold')
          AND (code = '6320' OR LOWER(COALESCE(name, '')) LIKE '%bad debt%')
        ORDER BY CASE WHEN code = '6320' THEN 0 ELSE 1 END, code ASC
        LIMIT 1`,
      [companyId]
    );
    expAccountId = expRes.rows[0]?.id ?? null;
  }
  if (!expAccountId) {
    throw new AccountingError(
      400,
      'No bad debt expense account found (expected code 6320 or name containing "bad debt"). Provide expenseAccountId.',
      'MISSING_EXPENSE_ACCOUNT'
    );
  }

  const today = todayIsoDate();
  const journal = await postJournalEntry(tx, companyId, actor, {
    txnDate: today,
    description: `Bad Debt / Balance Write-off: Invoice #${inv.invoice_number} (${input.reason})`,
    reference: inv.invoice_number,
    sourceType: 'manual',
    sourceId: inv.id,
    idempotencyKey: input.idempotencyKey ? `${String(input.idempotencyKey).trim().slice(0, 100)}:je` : undefined,
    lines: [
      {
        accountId: expAccountId,
        debit: formatDecimal4(writeOff4),
        credit: '0.0000',
        description: `Write-off expense #${inv.invoice_number} - ${input.reason}`,
      },
      {
        accountId: ctx.ar1100,
        debit: '0.0000',
        credit: formatDecimal4(writeOff4),
        description: `AR relief #${inv.invoice_number}`,
        partyType: 'customer',
        partyId: inv.customer_id,
      },
    ],
  });

  const newBalance4 = currentBalance4 - writeOff4;
  const newWriteOff4 = parseDecimal4(inv.write_off_amount) + writeOff4;
  const newStatus = newBalance4 === 0n ? 'paid' : 'partial';

  await tx.query(
    `UPDATE invoices
        SET balance_due = $3::NUMERIC(19,4),
            write_off_amount = $4::NUMERIC(19,4),
            write_off_reason = $5,
            write_off_journal_id = $6,
            status = $7
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      inv.id,
      formatDecimal4(newBalance4),
      formatDecimal4(newWriteOff4),
      input.reason,
      journal.transaction.id,
      newStatus,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'INVOICE_BALANCE_WRITTEN_OFF',
    tableName: 'invoices',
    recordId: inv.id,
    newValues: { invoiceNumber: inv.invoice_number, writtenOffAmount: formatDecimal4(writeOff4), reason: input.reason },
  });

  const result = {
    invoiceId: inv.id,
    writtenOffAmount: formatDecimal4(writeOff4),
    remainingBalance: formatDecimal4(newBalance4),
    status: newStatus,
    journalTxnId: journal.transaction.id,
  };
  await saveRouteIdempotency(tx, companyId, route, input.idempotencyKey, idem.payloadHash, 200, result, actor.userId);
  return result;
}

export async function toggleInvoiceDispute(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  invoiceId: number,
  disputeReason?: string,
  options: { desiredDisputed?: boolean; idempotencyKey?: string | null } = {}
): Promise<{ invoiceId: number; isDisputed: boolean; disputedAt: string | null; disputeReason: string | null; idempotentReplay?: boolean }> {
  const route = 'invoice_toggle_dispute';
  const idemPayload = {
    invoiceId: Number(invoiceId),
    disputeReason: disputeReason ? String(disputeReason).trim() : null,
    desiredDisputed: typeof options.desiredDisputed === 'boolean' ? options.desiredDisputed : null,
  };
  const idem = await checkRouteIdempotency<any>(tx, companyId, route, options.idempotencyKey, idemPayload);
  if (idem.hit) return { ...idem.response, idempotentReplay: true };
  const invRes = await tx.query<{ id: number; invoice_number: string; disputed_at: string | null; dispute_reason: string | null }>(
    `SELECT id, invoice_number, disputed_at, dispute_reason FROM invoices WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId]
  );
  if (!invRes.rows.length) {
    throw new AccountingError(404, `Invoice ${invoiceId} not found`, 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  const isCurrentlyDisputed = Boolean(inv.disputed_at);
  const targetDisputed = typeof options.desiredDisputed === 'boolean' ? options.desiredDisputed : !isCurrentlyDisputed;

  if (targetDisputed === isCurrentlyDisputed) {
    const result = {
      invoiceId,
      isDisputed: isCurrentlyDisputed,
      disputedAt: inv.disputed_at,
      disputeReason: inv.dispute_reason,
    };
    await saveRouteIdempotency(tx, companyId, route, options.idempotencyKey, idem.payloadHash, 200, result, actor.userId);
    return result;
  }

  let newDisputedAt: string | null = null;
  let newDisputeReason: string | null = null;

  if (targetDisputed) {
    newDisputedAt = new Date().toISOString();
    newDisputeReason = disputeReason || 'Under customer query/dispute';
  }

  await tx.query(
    `UPDATE invoices
        SET disputed_at = $3,
            dispute_reason = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId, newDisputedAt, newDisputeReason]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: targetDisputed ? 'INVOICE_DISPUTE_PLACED' : 'INVOICE_DISPUTE_RELEASED',
    tableName: 'invoices',
    recordId: invoiceId,
    newValues: { invoiceNumber: inv.invoice_number, isDisputed: targetDisputed, disputeReason: newDisputeReason },
  });

  const result = {
    invoiceId,
    isDisputed: targetDisputed,
    disputedAt: newDisputedAt,
    disputeReason: newDisputeReason,
  };
  await saveRouteIdempotency(tx, companyId, route, options.idempotencyKey, idem.payloadHash, 200, result, actor.userId);
  return result;
}

export async function createInvoiceFromFulfillment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId?: number | null;
    salesOrderLineIds?: number[];
    deliveryNoteId?: number | null;
    invoiceDate?: string | null;
    dueDate?: string | null;
    notes?: string | null;
    idempotencyKey?: string | null;
    allowPreDeliveryOverride?: boolean;
  }
) {
  const route = 'invoice_from_fulfillment';
  const idem = await checkRouteIdempotency<{ invoice: any }>(tx, companyId, route, input.idempotencyKey, input);
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  const lineIds = Array.from(new Set((input.salesOrderLineIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0)));
  let candidateLines: any[] = [];
  if (input.deliveryNoteId) {
    const dnRes = await tx.query<any>(
      `SELECT dnl.sales_order_line_id, dnl.work_order_id, dnl.quantity_dispatched::text, dn.customer_id, dn.branch_id
         FROM delivery_note_lines dnl
         JOIN delivery_notes dn ON dn.company_id = dnl.company_id AND dn.id = dnl.delivery_note_id
        WHERE dnl.company_id = $1 AND dnl.delivery_note_id = $2`,
      [companyId, Number(input.deliveryNoteId)]
    );
    if (dnRes.rows.length === 0) throw new AccountingError(404, 'Delivery note not found or has no lines', 'DELIVERY_NOTE_NOT_FOUND');
    if (input.customerId && Number(dnRes.rows[0].customer_id) !== Number(input.customerId)) {
      throw new AccountingError(409, 'Delivery note customer does not match requested customer', 'CUSTOMER_MISMATCH');
    }
    input.customerId = Number(dnRes.rows[0].customer_id);
    if (dnRes.rows[0].branch_id != null) {
      (input as any).__dnBranchId = Number(dnRes.rows[0].branch_id);
    }
    candidateLines = dnRes.rows.filter((r: any) => r.sales_order_line_id != null).map((r: any) => ({
      salesOrderLineId: Number(r.sales_order_line_id),
      workOrderId: r.work_order_id == null ? null : Number(r.work_order_id),
      deliveryNoteId: Number(input.deliveryNoteId),
      qtyHint: Number(r.quantity_dispatched),
    }));
  }

  if (lineIds.length > 0) {
    for (const id of lineIds) candidateLines.push({ salesOrderLineId: id, workOrderId: null, deliveryNoteId: input.deliveryNoteId ? Number(input.deliveryNoteId) : null, qtyHint: null });
  }
  if (candidateLines.length === 0) throw new AccountingError(400, 'No sales order lines provided for fulfillment invoicing', 'NO_FULFILLMENT_LINES');

  // Deduplicate by salesOrderLineId
  const bySol = new Map<number, any>();
  for (const c of candidateLines) if (!bySol.has(c.salesOrderLineId)) bySol.set(c.salesOrderLineId, c);
  const solIds = Array.from(bySol.keys());

  const solRes = await tx.query<any>(
    `SELECT sol.*, so.customer_id, so.branch_id AS so_branch_id, so.sales_order_number,
            so.tax_rate AS so_tax_rate,
            so.discount_type AS so_discount_type, so.discount_value::text AS so_discount_value,
            COALESCE(so.discount_amount, 0)::text AS so_discount_amount,
            COALESCE(so.other_charges, 0)::text AS so_other_charges
       FROM sales_order_lines sol
       JOIN sales_orders so ON so.company_id = sol.company_id AND so.id = sol.sales_order_id
      WHERE sol.company_id = $1 AND sol.id = ANY($2::BIGINT[])
      FOR UPDATE`,
    [companyId, solIds]
  );
  if (solRes.rows.length !== solIds.length) throw new AccountingError(404, 'One or more sales order lines not found', 'SO_LINE_NOT_FOUND');

  const customerId = Number(input.customerId || solRes.rows[0].customer_id);
  const soBranchIds = new Set<number>();
  const soIds = new Set<number>();
  for (const r of solRes.rows) {
    if (Number(r.customer_id) !== customerId) throw new AccountingError(409, 'Consolidated invoicing requires lines from the same customer', 'CUSTOMER_MISMATCH');
    if (r.so_branch_id != null) soBranchIds.add(Number(r.so_branch_id));
    if (r.sales_order_id != null) soIds.add(Number(r.sales_order_id));
  }
  const inheritedBranchId =
    (input as any).__dnBranchId ?? (soBranchIds.size === 1 ? Array.from(soBranchIds)[0] : null);

  const invoiceLines: InvoiceLineInput[] = [];
  for (const sol of solRes.rows) {
    const qtyDelivered = Number(sol.qty_delivered);
    const qtyInvoiced = Number(sol.qty_invoiced);
    const qtyOrdered = Number(sol.quantity);
    const depositPercent = Number(sol.deposit_percent || 0);
    const preAllowed = Boolean(sol.pre_delivery_invoice_allowed) && Boolean(input.allowPreDeliveryOverride) && hasPermission(actor.role, 'invoices:override_delivery_guard');
    const depositCapQty = depositPercent > 0 ? qtyOrdered * (depositPercent / 100) : qtyOrdered;
    const maxInvoicable = preAllowed ? Math.min(qtyOrdered, depositCapQty) : qtyDelivered;
    const preDeliveryRequested = maxInvoicable > qtyDelivered + 1e-9;
    if (preDeliveryRequested && depositPercent > 0 && qtyInvoiced >= depositCapQty - 1e-9) {
      throw new AccountingError(409, `Pre-delivery invoice exceeds deposit cap for sales order line ${sol.id}. Deposit cap ${depositPercent}% (${depositCapQty.toFixed(6)}), already invoiced ${qtyInvoiced}.`, 'DEPOSIT_CAP_EXCEEDED');
    }
    const billableQty = Math.max(0, Math.min(maxInvoicable, qtyOrdered) - qtyInvoiced);
    if (billableQty <= 1e-9) continue;
    const hint = bySol.get(Number(sol.id));
    invoiceLines.push({
      itemId: sol.item_id == null ? null : Number(sol.item_id),
      variantId: sol.variant_id == null ? null : Number(sol.variant_id),
      description: sol.description,
      quantity: billableQty,
      rate: Number(sol.rate),
      unitCost:
        sol.item_id != null && sol.fulfillment_type === 'custom_print'
          ? undefined
          : Number(sol.unit_cost) > 0 || sol.item_id == null
          ? Number(sol.unit_cost)
          : undefined,
      taxable: Boolean(sol.taxable),
      salesOrderLineId: Number(sol.id),
      workOrderId: hint?.workOrderId ?? null,
      deliveryNoteId: hint?.deliveryNoteId ?? null,
    });
  }
  if (invoiceLines.length === 0) throw new AccountingError(409, 'No delivered, uninvoiced quantity available for the selected lines', 'NOTHING_TO_INVOICE');

  let inheritedTaxRate: number | string | undefined;
  let inheritedDiscountType: 'amount' | 'percent' | null | undefined;
  let inheritedDiscountValue: string | null | undefined;
  let inheritedDiscountAmount: string | undefined;
  let inheritedOtherCharges: string | undefined;
  if (soIds.size === 1) {
    const singleSoId = Array.from(soIds)[0];
    const firstRow = solRes.rows[0];
    inheritedTaxRate = firstRow.so_tax_rate ?? undefined;
    const priorInvRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM invoice_lines il
         JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
         JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
        WHERE il.company_id = $1 AND sol.sales_order_id = $2 AND i.status <> 'voided'`,
      [companyId, singleSoId]
    );
    if (Number(priorInvRes.rows[0]?.cnt ?? 0) === 0) {
      const allActiveRes = await tx.query<{ id: number; active_qty: string }>(
        `SELECT id, GREATEST(0, quantity - qty_cancelled)::text AS active_qty
           FROM sales_order_lines
          WHERE company_id = $1 AND sales_order_id = $2 AND status <> 'cancelled'`,
        [companyId, singleSoId]
      );
      const billedQtyBySol = new Map(invoiceLines.map(il => [Number(il.salesOrderLineId), Number(il.quantity)]));
      const coversFullOrder =
        allActiveRes.rows.length > 0 &&
        allActiveRes.rows.every(r => {
          const activeQty = Number(r.active_qty || 0);
          return activeQty <= 1e-9 || (billedQtyBySol.get(Number(r.id)) ?? 0) >= activeQty - 1e-6;
        });
      if (coversFullOrder) {
        inheritedDiscountType = (firstRow.so_discount_type as 'amount' | 'percent' | null) ?? null;
        inheritedDiscountValue = firstRow.so_discount_value ?? null;
        inheritedDiscountAmount = firstRow.so_discount_amount ?? undefined;
        inheritedOtherCharges = firstRow.so_other_charges ?? undefined;
      }
    }
  }

  const inv = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
    customerId,
    branchId: inheritedBranchId,
    invoiceDate: input.invoiceDate || todayIsoDate(),
    dueDate: input.dueDate || undefined,
    taxRate: inheritedTaxRate,
    discountType: inheritedDiscountType,
    discountValue: inheritedDiscountValue,
    discountAmount: inheritedDiscountAmount,
    otherCharges: inheritedOtherCharges,
    notes: input.notes || 'Invoice created from fulfillment',
    lines: invoiceLines,
    idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:inner` : undefined,
  } as any);

  const response = { invoice: inv.invoice, consolidatedLineCount: invoiceLines.length };
  await saveRouteIdempotency(tx, companyId, route, input.idempotencyKey, idem.payloadHash, 201, response, actor.userId ?? 0);
  return response;
}
