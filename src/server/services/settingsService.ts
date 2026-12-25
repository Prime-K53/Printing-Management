import type { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import {
  DEFAULT_MASTER_SETTINGS,
  MasterSettingsBundle,
  MasterSettingsSectionKey,
  normalizeUnifiedDesign,
  parsePaymentTermsDays,
} from '../../shared/settingsSchema.ts';
import {
  ITEM_PICTURE_DISPLAY_MODES,
  POS_PICTURE_LAYOUTS,
} from '../../shared/itemPicture.ts';

type Queryable = {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};

const SECTION_SETTING_PREFIX = 'master_settings.';

const LEGACY_KEYS = [
  'printing.extra_typing_finishing_per_page',
  'printing.manual_selling_price_per_sheet',
  'company.default_bank_account_id',
  'company.default_payment_terms',
  'branding.logo_base64',
  'branding.signature_base64',
  'documents.footer_text',
  'documents.invoice_number_prefix',
  'documents.unified_numbering_design',
  'documents.default_tax_code',
  'wallet_liability_account_code',
  'closing_date',
  'period_close.enforce_checklist',
] as const;

export interface PaymentAccountConfigRow {
  id: number;
  accountKind: 'bank' | 'mobile_money' | 'cash_desk' | 'card_merchant';
  providerName: string;
  accountName: string;
  accountNumber: string;
  branchOrCode: string | null;
  currencyCode: string;
  referencePrefix: string | null;
  paymentInstructions: string | null;
  glAccountId: number | null;
  showOnInvoices: boolean;
  isDefault: boolean;
  isActive: boolean;
}

export interface WarehouseRow {
  id: number;
  code: string;
  name: string;
  siteCode: string | null;
  locationType: 'warehouse' | 'press_floor' | 'retail_counter' | 'dispatch_bay' | 'store_room';
  address: string | null;
  managerName: string | null;
  allowNegativeStock: boolean;
  isDefault: boolean;
  isActive: boolean;
}

export interface UnitOfMeasureRow {
  id: number;
  code: string;
  name: string;
  category: 'quantity' | 'sheet' | 'weight' | 'length' | 'area' | 'volume' | 'time';
  baseUnitCode: string | null;
  conversionFactor: number;
  isDefault: boolean;
  isActive: boolean;
}

export interface FinishingOptionRow {
  id: number;
  code: string;
  name: string;
  category: 'binding' | 'cutting' | 'laminating' | 'folding' | 'collating' | 'stapling' | 'packaging' | 'other';
  pricingBasis: 'per_unit' | 'per_page' | 'per_sheet' | 'flat_job';
  defaultPrice: number;
  minCharge: number;
  defaultWastePct: number;
  requiresQc: boolean;
  description: string | null;
  isActive: boolean;
}

export interface ProfitMarkupRuleRow {
  id: number;
  name: string;
  scope: 'global' | 'category' | 'product' | 'service';
  itemType: string | null;
  itemId: number | null;
  categoryName: string | null;
  calculationMethod: 'cost_plus' | 'gross_margin';
  markupPercent: number;
  minMarginPercent: number;
  allowLineOverride: boolean;
  priority: number;
  isActive: boolean;
}

export interface CustomerSegmentRow {
  id: number;
  code: string;
  name: string;
  description: string | null;
  defaultDiscountPct: number;
  defaultTerms: string;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
  applicableClassifications?: string[];
  defaultPriceListId?: number | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  customerCount?: number;
}

export interface PriceListRow {
  id: number;
  code: string;
  name: string;
  description: string | null;
  segmentId: number | null;
  segmentCode: string | null;
  segmentName: string | null;
  currencyCode: string;
  priority: number;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isDefault: boolean;
  isActive: boolean;
  status?: 'active' | 'inactive' | 'archived';
  branchId?: number | null;
  warehouseId?: number | null;
  parentPriceListId?: number | null;
  archivedAt?: string | null;
  ruleCount?: number;
}

export interface PricingRuleRow {
  id: number;
  name: string;
  ruleType:
    | 'contract_specific'
    | 'customer_specific'
    | 'customer_promotional'
    | 'customer_tier'
    | 'volume_discount'
    | 'product_pricing'
    | 'service_pricing'
    | 'promotional';
  customerId: number | null;
  customerTier: string | null;
  priceListId: number | null;
  itemId: number | null;
  itemType: string | null;
  categoryName?: string | null;
  branchId?: number | null;
  warehouseId?: number | null;
  contractId?: number | null;
  contractRef?: string | null;
  minQty: number;
  maxQty: number | null;
  priceMode: 'fixed_price' | 'percent_discount' | 'markup_override';
  ruleValue: number;
  minSellingPrice: number | null;
  priority: number;
  isPromotional: boolean;
  stackingMode?: 'exclusive' | 'stackable' | 'best_price';
  status?: 'active' | 'scheduled' | 'suspended' | 'expired' | 'archived';
  approvalStatus?: 'approved' | 'pending_approval' | 'rejected';
  description: string | null;
  reason?: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isActive: boolean;
}

export interface TransportCostRateRow {
  id: number;
  name: string;
  allocationMethod: 'flat_per_job' | 'per_km' | 'per_kg' | 'percent_of_subtotal' | 'zone';
  zoneName: string | null;
  rateAmount: number;
  minCharge: number;
  freeThreshold: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
}

export interface MasterSettingsPayload {
  companyId: number;
  slug: string;
  role: string;
  settings: MasterSettingsBundle;
  tables: {
    paymentAccounts: PaymentAccountConfigRow[];
    warehouses: WarehouseRow[];
    unitsOfMeasure: UnitOfMeasureRow[];
    finishingOptions: FinishingOptionRow[];
    profitMarkupRules: ProfitMarkupRuleRow[];
    pricingRules: PricingRuleRow[];
    customerSegments: CustomerSegmentRow[];
    priceLists: PriceListRow[];
    transportCostRates: TransportCostRateRow[];
  };
  environmentStatus: {
    geminiConfigured: boolean;
    twilioConfigured: boolean;
    smtpConfigured: boolean;
    simplefinConfigured: boolean;
    rlsActive: boolean;
    appVersion: string;
  };
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { ...fallback, ...parsed };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function strVal(val: unknown, fallback = '', maxLen = 1000): string {
  if (val === null || val === undefined) return fallback;
  return String(val).trim().slice(0, maxLen);
}

function boolVal(val: unknown, fallback: boolean): boolean {
  if (val === undefined || val === null) return fallback;
  return Boolean(val);
}

async function readSettingMap(tx: Queryable, companyId: number): Promise<Map<string, string | null>> {
  const res = await tx.query<{ setting_key: string; setting_value: string | null }>(
    `SELECT setting_key, setting_value
       FROM company_settings
      WHERE company_id = $1
        AND (setting_key = ANY($2::TEXT[]) OR setting_key LIKE $3)`,
    [companyId, [...LEGACY_KEYS], `${SECTION_SETTING_PREFIX}%`]
  );
  return new Map(res.rows.map(r => [r.setting_key, r.setting_value]));
}

async function upsertSettingKey(
  tx: Queryable,
  companyId: number,
  key: string,
  value: string
): Promise<void> {
  await tx.query(
    `INSERT INTO company_settings (company_id, setting_key, setting_value)
     VALUES ($1, $2, $3)
     ON CONFLICT (company_id, setting_key)
     DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()`,
    [companyId, key, value]
  );
}

export async function seedCompanySettingsDefaults(tx: Queryable, companyId: number): Promise<void> {
  await tx.query(
    `INSERT INTO warehouses (company_id, code, name, site_code, location_type, is_default, is_active)
     VALUES ($1, 'MAIN', 'Main Warehouse & Press Store', 'HQ', 'warehouse', TRUE, TRUE)
     ON CONFLICT (company_id, code) DO NOTHING`,
    [companyId]
  );
  await tx.query(
    `INSERT INTO units_of_measure (company_id, code, name, category, base_unit_code, conversion_factor, is_default, is_active)
     VALUES
       ($1, 'SHT', 'Sheet', 'sheet', 'SHT', 1, TRUE, TRUE),
       ($1, 'RM', 'Ream (500 Sheets)', 'sheet', 'SHT', 500, FALSE, TRUE),
       ($1, 'EA', 'Each / Unit', 'quantity', 'EA', 1, FALSE, TRUE),
       ($1, 'PKT', 'Packet', 'quantity', 'EA', 100, FALSE, TRUE),
       ($1, 'BOX', 'Box', 'quantity', 'EA', 10, FALSE, TRUE),
       ($1, 'BTL', 'Bottle / Cartridge', 'volume', 'BTL', 1, FALSE, TRUE),
       ($1, 'KG', 'Kilogram', 'weight', 'KG', 1, FALSE, TRUE)
     ON CONFLICT (company_id, code) DO NOTHING`,
    [companyId]
  );
  await tx.query(
    `INSERT INTO finishing_options (company_id, code, name, category, pricing_basis, default_price, min_charge, default_waste_pct, requires_qc, is_active)
     VALUES
       ($1, 'CUT', 'Guillotine Cutting & Trimming', 'cutting', 'flat_job', 0, 0, 1.5, TRUE, TRUE),
       ($1, 'FOLD', 'Creasing & Folding', 'folding', 'per_unit', 0, 0, 1.0, FALSE, TRUE),
       ($1, 'COLLATE', 'Sheet Collating', 'collating', 'per_page', 0, 0, 0.5, TRUE, TRUE),
       ($1, 'STAPLE', 'Corner / Side Stapling', 'stapling', 'per_unit', 0, 0, 0.5, FALSE, TRUE),
       ($1, 'SADDLE', 'Saddle Stitching', 'binding', 'per_unit', 0, 0, 1.0, TRUE, TRUE),
       ($1, 'SPIRAL', 'Spiral / Wire-O Binding', 'binding', 'per_unit', 0, 0, 1.0, TRUE, TRUE),
       ($1, 'PERFECT', 'Perfect / Spine Binding', 'binding', 'per_unit', 0, 0, 2.0, TRUE, TRUE),
       ($1, 'LAMINATE', 'Thermal Lamination', 'laminating', 'per_sheet', 0, 0, 2.0, TRUE, TRUE),
       ($1, 'PACKAGE', 'Shrink Wrap & Packaging', 'packaging', 'flat_job', 0, 0, 0.0, FALSE, TRUE)
     ON CONFLICT (company_id, code) DO NOTHING`,
    [companyId]
  );
}

export async function readMasterSettingsBundle(
  tx: Queryable,
  companyId: number
): Promise<{ companyRow: any; settings: MasterSettingsBundle }> {
  const compRes = await tx.query<any>(
    `SELECT id, slug, name, legal_name, tax_id_ein, address, city_state_zip, phone, email, website,
            base_currency, currency_symbol, fiscal_year_start_month, accounting_method,
            sales_tax_rate::text, rounding_mode, decimal_places, theme,
            COALESCE(timezone, 'Africa/Blantyre') AS timezone,
            COALESCE(locale, 'en-MW') AS locale,
            COALESCE(date_format, 'YYYY-MM-DD') AS date_format,
            COALESCE(postal_address, '') AS postal_address,
            COALESCE(registration_number, '') AS registration_number,
            COALESCE(tagline, '') AS tagline,
            COALESCE(accent_color, '#146b60') AS accent_color
       FROM companies
      WHERE id = $1
      LIMIT 1`,
    [companyId]
  );
  if (compRes.rows.length === 0) {
    throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
  }
  const c = compRes.rows[0];
  const kv = await readSettingMap(tx, companyId);

  const sec = <T extends Record<string, any>>(key: MasterSettingsSectionKey, fallback: T): T =>
    safeJsonParse<T>(kv.get(`${SECTION_SETTING_PREFIX}${key}`), fallback);

  const numKey = (k: string, fallback: number): number => {
    const raw = kv.get(k);
    if (raw === null || raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };

  const orgJson = sec('organization', DEFAULT_MASTER_SETTINGS.organization as any);
  const appJson = sec('appearance', DEFAULT_MASTER_SETTINGS.appearance as any);
  const fyJson = sec('financialYears', DEFAULT_MASTER_SETTINGS.financialYears as any);
  const currJson = sec('currencies', DEFAULT_MASTER_SETTINGS.currencies as any);
  const coaJson = sec('chartOfAccounts', DEFAULT_MASTER_SETTINGS.chartOfAccounts);
  const payJson = sec('paymentDetails', DEFAULT_MASTER_SETTINGS.paymentDetails);
  const discJson = sec('discountsTax', DEFAULT_MASTER_SETTINGS.discountsTax);
  const prodJson = sec('production', DEFAULT_MASTER_SETTINGS.production);
  const pdfJson = sec('pdfTemplates', DEFAULT_MASTER_SETTINGS.pdfTemplates);
  const docJson = sec('documentNumbering', DEFAULT_MASTER_SETTINGS.documentNumbering);
  const refJson = sec('referral', DEFAULT_MASTER_SETTINGS.referral);
  const aiJson = sec('ai', DEFAULT_MASTER_SETTINGS.ai);

  const enforceChecklistRaw = kv.get('period_close.enforce_checklist');
  const enforcePeriodChecklist =
    enforceChecklistRaw !== null && enforceChecklistRaw !== undefined
      ? enforceChecklistRaw === 'true' || enforceChecklistRaw === '1'
      : true;

  const settings: MasterSettingsBundle = {
    organization: {
      ...orgJson,
      name: c.name || '',
      legalName: c.legal_name || c.name || '',
      registrationNumber: c.registration_number || orgJson.registrationNumber || '',
      ein: c.tax_id_ein || '',
      tagline: c.tagline || orgJson.tagline || '',
      phone: c.phone || '',
      email: c.email || '',
      website: c.website || '',
      address: c.address || '',
      postalAddress: c.postal_address || orgJson.postalAddress || '',
      cityStateZip: c.city_state_zip || '',
      timezone: c.timezone || 'Africa/Blantyre',
      locale: c.locale || 'en-MW',
      dateFormat: (c.date_format || 'YYYY-MM-DD') as any,
    },
    appearance: {
      ...appJson,
      theme: (c.theme || 'light') as any,
      accentColor: c.accent_color || '#146b60',
      logoBase64: kv.get('branding.logo_base64') || '',
      signatureBase64: kv.get('branding.signature_base64') || '',
    },
    operations: sec('operations', DEFAULT_MASTER_SETTINGS.operations),
    financialYears: {
      ...fyJson,
      fiscalYearStartMonth: Number(c.fiscal_year_start_month || 1),
      closingDate: kv.get('closing_date') || '',
      enforcePeriodChecklist,
    },
    currencies: {
      ...currJson,
      baseCurrency: c.base_currency || 'MWK',
      currencySymbol: c.currency_symbol || 'K',
      decimalPlaces: (Number(c.decimal_places || 2) as 2 | 3 | 4),
      roundingMode: (c.rounding_mode === 'HALF_EVEN' ? 'HALF_EVEN' : 'HALF_UP'),
      accountingMethod: (c.accounting_method === 'cash' ? 'cash' : 'accrual'),
    },
    chartOfAccounts: {
      ...coaJson,
      defaultDepositAccountId: kv.get('company.default_bank_account_id') ?? coaJson.defaultDepositAccountId ?? '',
      walletLiabilityAccountCode: kv.get('wallet_liability_account_code') || coaJson.walletLiabilityAccountCode || '2310',
    },
    paymentDetails: {
      ...payJson,
      defaultPaymentTerms: kv.get('company.default_payment_terms') || payJson.defaultPaymentTerms || 'Due on Receipt',
      acceptedMethods: {
        ...DEFAULT_MASTER_SETTINGS.paymentDetails.acceptedMethods,
        ...(payJson.acceptedMethods || {}),
      },
    },
    salesPos: sec('salesPos', DEFAULT_MASTER_SETTINGS.salesPos),
    customersSuppliers: sec('customersSuppliers', DEFAULT_MASTER_SETTINGS.customersSuppliers),
    discountsTax: {
      ...discJson,
      salesTaxRate: Number(c.sales_tax_rate ?? discJson.salesTaxRate ?? 0),
      defaultTaxCode: kv.get('documents.default_tax_code') ?? discJson.defaultTaxCode ?? '',
    },
    transactionPolicies: sec('transactionPolicies', DEFAULT_MASTER_SETTINGS.transactionPolicies),
    inventory: {
      ...sec('inventory', DEFAULT_MASTER_SETTINGS.inventory),
      valuationMethod: 'fifo' as const,
    },
    locations: sec('locations', DEFAULT_MASTER_SETTINGS.locations),
    production: {
      ...prodJson,
      extraTypingFinishingPerPage: numKey(
        'printing.extra_typing_finishing_per_page',
        prodJson.extraTypingFinishingPerPage ?? 0
      ),
      manualSellingPricePerSheet: numKey(
        'printing.manual_selling_price_per_sheet',
        prodJson.manualSellingPricePerSheet ?? 0
      ),
      assessmentTypes: Array.isArray(prodJson.assessmentTypes)
        ? prodJson.assessmentTypes.map((a: any, idx: number) => ({
            id: String(a?.id || `assess_${idx + 1}`).slice(0, 64),
            name: String(a?.name || '').slice(0, 120),
            pagesPerLearner: Math.max(1, Math.trunc(Number(a?.pagesPerLearner) || 4)),
            amountPerLearner: Math.max(0, Number(a?.amountPerLearner) || 0),
          })).filter((a: any) => a.name.trim().length > 0)
        : DEFAULT_MASTER_SETTINGS.production.assessmentTypes,
    },
    finishing: sec('finishing', DEFAULT_MASTER_SETTINGS.finishing),
    profitMarkups: sec('profitMarkups', DEFAULT_MASTER_SETTINGS.profitMarkups),
    pricingRules: sec('pricingRules', DEFAULT_MASTER_SETTINGS.pricingRules),
    transport: sec('transport', DEFAULT_MASTER_SETTINGS.transport),
    pdfTemplates: {
      ...pdfJson,
      accentColor: pdfJson.accentColor || c.accent_color || '#146b60',
      defaultFooterText: kv.get('documents.footer_text') ?? pdfJson.defaultFooterText ?? '',
      enabledDocuments: {
        ...DEFAULT_MASTER_SETTINGS.pdfTemplates.enabledDocuments,
        ...(pdfJson.enabledDocuments || {}),
      },
    },
    documentNumbering: {
      ...docJson,
      unifiedDesign: normalizeUnifiedDesign(
        kv.get('documents.unified_numbering_design') ?? docJson.unifiedDesign ?? ''
      ),
      invoicePrefix: (kv.get('documents.invoice_number_prefix') || docJson.invoicePrefix || 'INV').trim() || 'INV',
      documentTerminology: {
        ...DEFAULT_MASTER_SETTINGS.documentNumbering.documentTerminology,
        ...(docJson.documentTerminology || {}),
      },
    },
    notifications: {
      ...sec('notifications', DEFAULT_MASTER_SETTINGS.notifications),
      eventTriggers: {
        ...DEFAULT_MASTER_SETTINGS.notifications.eventTriggers,
        ...(sec('notifications', DEFAULT_MASTER_SETTINGS.notifications).eventTriggers || {}),
      },
    },
    integrations: sec('integrations', DEFAULT_MASTER_SETTINGS.integrations),
    referral: {
      ...refJson,
      // Enforce non-negotiable business invariants (5% discount / 5% reward / spend-only wallet)
      refereeDiscountPercent: 5,
      referrerRewardPercent: 5,
      walletSpendOnly: true,
      walletNonWithdrawable: true,
    },
    ai: {
      ...aiJson,
      // Enforce non-negotiable AI governance invariants
      aiMemoryContextOnly: true,
      aiMakerCheckerEnforced: true,
      aiAbstainWhenUngrounded: true,
    },
    security: sec('security', DEFAULT_MASTER_SETTINGS.security),
    privacy: sec('privacy', DEFAULT_MASTER_SETTINGS.privacy),
    systemAdmin: sec('systemAdmin', DEFAULT_MASTER_SETTINGS.systemAdmin),
  };

  return { companyRow: c, settings };
}

export async function listDomainTables(tx: Queryable, companyId: number): Promise<MasterSettingsPayload['tables']> {
  const [payRes, whRes, uomRes, finRes, markupRes, priceRes, transRes, segRes, plRes] = await Promise.all([
    tx.query<any>(
      `SELECT id, account_kind, provider_name, account_name, account_number, branch_or_code,
              currency_code, reference_prefix, payment_instructions, gl_account_id,
              show_on_invoices, is_default, is_active
         FROM payment_accounts_config
        WHERE company_id = $1
        ORDER BY is_default DESC, id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, code, name, site_code, location_type, address, manager_name,
              allow_negative_stock, is_default, is_active
         FROM warehouses
        WHERE company_id = $1
        ORDER BY is_default DESC, code ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, code, name, category, base_unit_code, conversion_factor::text, is_default, is_active
         FROM units_of_measure
        WHERE company_id = $1
        ORDER BY is_default DESC, code ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, code, name, category, pricing_basis, default_price::text, min_charge::text,
              default_waste_pct::text, requires_qc, description, is_active
         FROM finishing_options
        WHERE company_id = $1
        ORDER BY category ASC, name ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, name, scope, item_type, item_id, category_name, calculation_method,
              markup_percent::text, min_margin_percent::text, allow_line_override, priority, is_active
         FROM profit_markup_rules
        WHERE company_id = $1
        ORDER BY priority ASC, id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, name, rule_type, customer_id, customer_tier, price_list_id, item_id, item_type,
              category_name, branch_id, warehouse_id, contract_id, contract_ref,
              min_qty::text, max_qty::text, price_mode, rule_value::text, min_selling_price::text,
              priority, is_promotional, stacking_mode, status, approval_status, description, reason,
              effective_from::text, effective_to::text, is_active
         FROM pricing_rules
        WHERE company_id = $1
        ORDER BY priority ASC, id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, name, allocation_method, zone_name, rate_amount::text, min_charge::text,
              free_threshold::text, effective_from::text, effective_to::text, is_active
         FROM transport_cost_rates
        WHERE company_id = $1
        ORDER BY effective_from DESC, id ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT cs.id, cs.code, cs.name, cs.description,
              cs.default_discount_pct::text AS default_discount_pct,
              cs.default_terms, cs.sort_order, cs.is_system, cs.is_active,
              cs.applicable_classifications, cs.default_price_list_id,
              cs.effective_from::text, cs.effective_to::text,
              (SELECT COUNT(*)::int FROM customers c
                WHERE c.company_id = cs.company_id
                  AND (c.customer_segment_id = cs.id OR (c.customer_segment_id IS NULL AND c.customer_type = cs.code))) AS customer_count
         FROM customer_segments cs
        WHERE cs.company_id = $1
        ORDER BY cs.sort_order ASC, cs.name ASC`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT pl.id, pl.code, pl.name, pl.description, pl.segment_id,
              cs.code AS segment_code, cs.name AS segment_name,
              pl.currency_code, pl.priority, pl.effective_from::text, pl.effective_to::text,
              pl.is_default, pl.is_active, pl.status, pl.branch_id, pl.warehouse_id,
              pl.parent_price_list_id, pl.archived_at::text,
              (SELECT COUNT(*)::int FROM pricing_rules pr
                WHERE pr.company_id = pl.company_id AND pr.price_list_id = pl.id AND pr.is_active = TRUE AND pr.status <> 'archived') AS rule_count
         FROM price_lists pl
         LEFT JOIN customer_segments cs ON cs.company_id = pl.company_id AND cs.id = pl.segment_id
        WHERE pl.company_id = $1
        ORDER BY pl.is_default DESC, pl.priority ASC, pl.name ASC`,
      [companyId]
    ),
  ]);

  return {
    paymentAccounts: payRes.rows.map(r => ({
      id: Number(r.id),
      accountKind: r.account_kind,
      providerName: r.provider_name,
      accountName: r.account_name,
      accountNumber: r.account_number,
      branchOrCode: r.branch_or_code,
      currencyCode: r.currency_code,
      referencePrefix: r.reference_prefix,
      paymentInstructions: r.payment_instructions,
      glAccountId: r.gl_account_id ? Number(r.gl_account_id) : null,
      showOnInvoices: Boolean(r.show_on_invoices),
      isDefault: Boolean(r.is_default),
      isActive: Boolean(r.is_active),
    })),
    warehouses: whRes.rows.map(r => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      siteCode: r.site_code,
      locationType: r.location_type,
      address: r.address,
      managerName: r.manager_name,
      allowNegativeStock: Boolean(r.allow_negative_stock),
      isDefault: Boolean(r.is_default),
      isActive: Boolean(r.is_active),
    })),
    unitsOfMeasure: uomRes.rows.map(r => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      category: r.category,
      baseUnitCode: r.base_unit_code,
      conversionFactor: Number(r.conversion_factor ?? 1),
      isDefault: Boolean(r.is_default),
      isActive: Boolean(r.is_active),
    })),
    finishingOptions: finRes.rows.map(r => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      category: r.category,
      pricingBasis: r.pricing_basis,
      defaultPrice: Number(r.default_price ?? 0),
      minCharge: Number(r.min_charge ?? 0),
      defaultWastePct: Number(r.default_waste_pct ?? 0),
      requiresQc: Boolean(r.requires_qc),
      description: r.description,
      isActive: Boolean(r.is_active),
    })),
    profitMarkupRules: markupRes.rows.map(r => ({
      id: Number(r.id),
      name: r.name,
      scope: r.scope,
      itemType: r.item_type,
      itemId: r.item_id ? Number(r.item_id) : null,
      categoryName: r.category_name,
      calculationMethod: r.calculation_method,
      markupPercent: Number(r.markup_percent ?? 0),
      minMarginPercent: Number(r.min_margin_percent ?? 0),
      allowLineOverride: Boolean(r.allow_line_override),
      priority: Number(r.priority ?? 100),
      isActive: Boolean(r.is_active),
    })),
    pricingRules: priceRes.rows.map(r => ({
      id: Number(r.id),
      name: r.name,
      ruleType: r.rule_type,
      customerId: r.customer_id ? Number(r.customer_id) : null,
      customerTier: r.customer_tier,
      priceListId: r.price_list_id ? Number(r.price_list_id) : null,
      itemId: r.item_id ? Number(r.item_id) : null,
      itemType: r.item_type,
      categoryName: r.category_name || null,
      branchId: r.branch_id != null ? Number(r.branch_id) : null,
      warehouseId: r.warehouse_id != null ? Number(r.warehouse_id) : null,
      contractId: r.contract_id != null ? Number(r.contract_id) : null,
      contractRef: r.contract_ref || null,
      minQty: Number(r.min_qty ?? 1),
      maxQty: r.max_qty != null ? Number(r.max_qty) : null,
      priceMode: r.price_mode,
      ruleValue: Number(r.rule_value ?? 0),
      minSellingPrice: r.min_selling_price != null ? Number(r.min_selling_price) : null,
      priority: Number(r.priority ?? 100),
      isPromotional: Boolean(r.is_promotional),
      stackingMode: r.stacking_mode || 'exclusive',
      status: r.status || (r.is_active ? 'active' : 'suspended'),
      approvalStatus: r.approval_status || 'approved',
      description: r.description || null,
      reason: r.reason || null,
      effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
      effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
      isActive: Boolean(r.is_active),
    })),
    customerSegments: segRes.rows.map(r => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      description: r.description || null,
      defaultDiscountPct: Number(r.default_discount_pct ?? 0),
      defaultTerms: r.default_terms || 'Net 30',
      sortOrder: Number(r.sort_order ?? 100),
      isSystem: Boolean(r.is_system),
      isActive: Boolean(r.is_active),
      applicableClassifications: Array.isArray(r.applicable_classifications) ? r.applicable_classifications : [],
      defaultPriceListId: r.default_price_list_id != null ? Number(r.default_price_list_id) : null,
      effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
      effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
      customerCount: Number(r.customer_count ?? 0),
    })),
    priceLists: plRes.rows.map(r => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      description: r.description || null,
      segmentId: r.segment_id != null ? Number(r.segment_id) : null,
      segmentCode: r.segment_code || null,
      segmentName: r.segment_name || null,
      currencyCode: r.currency_code || 'MWK',
      priority: Number(r.priority ?? 100),
      effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
      effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
      isDefault: Boolean(r.is_default),
      isActive: Boolean(r.is_active),
      status: r.status || (r.is_active ? 'active' : 'inactive'),
      branchId: r.branch_id != null ? Number(r.branch_id) : null,
      warehouseId: r.warehouse_id != null ? Number(r.warehouse_id) : null,
      parentPriceListId: r.parent_price_list_id != null ? Number(r.parent_price_list_id) : null,
      archivedAt: r.archived_at ? String(r.archived_at) : null,
      ruleCount: Number(r.rule_count ?? 0),
    })),
    transportCostRates: transRes.rows.map(r => ({
      id: Number(r.id),
      name: r.name,
      allocationMethod: r.allocation_method,
      zoneName: r.zone_name,
      rateAmount: Number(r.rate_amount ?? 0),
      minCharge: Number(r.min_charge ?? 0),
      freeThreshold: r.free_threshold != null ? Number(r.free_threshold) : null,
      effectiveFrom: String(r.effective_from).slice(0, 10),
      effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
      isActive: Boolean(r.is_active),
    })),
  };
}

export async function updateSettingsSection(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  section: MasterSettingsSectionKey,
  patch: Record<string, any>
): Promise<MasterSettingsBundle> {
  const validSections = new Set<string>(Object.keys(DEFAULT_MASTER_SETTINGS));
  if (!validSections.has(String(section))) {
    throw new AccountingError(400, `Unsupported settings section '${section}'`, 'INVALID_SETTINGS_SECTION');
  }
  const { companyRow, settings: beforeAll } = await readMasterSettingsBundle(tx, companyId);
  const beforeSection = beforeAll[section];

  switch (section) {
    case 'organization': {
      const name = strVal(patch.name, beforeAll.organization.name, 200);
      const legalName = strVal(patch.legalName, beforeAll.organization.legalName, 250);
      if (name.length < 2) throw new AccountingError(400, 'Company name must be at least 2 characters');
      const ein = strVal(patch.ein, beforeAll.organization.ein, 40);
      const address = strVal(patch.address, beforeAll.organization.address, 500);
      const postalAddress = strVal(patch.postalAddress, beforeAll.organization.postalAddress, 500);
      const cityStateZip = strVal(patch.cityStateZip, beforeAll.organization.cityStateZip, 200);
      const phone = strVal(patch.phone, beforeAll.organization.phone, 50);
      const email = strVal(patch.email, beforeAll.organization.email, 255);
      const website = strVal(patch.website, beforeAll.organization.website, 255);
      const timezone = strVal(patch.timezone, beforeAll.organization.timezone, 64) || 'Africa/Blantyre';
      const locale = strVal(patch.locale, beforeAll.organization.locale, 24) || 'en-MW';
      const dateFormat = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD MMM YYYY'].includes(patch.dateFormat)
        ? patch.dateFormat
        : beforeAll.organization.dateFormat;
      const registrationNumber = strVal(patch.registrationNumber, beforeAll.organization.registrationNumber, 80);
      const tagline = strVal(patch.tagline, beforeAll.organization.tagline, 250);

      await tx.query(
        `UPDATE companies
            SET name = $1, legal_name = $2, tax_id_ein = $3, address = $4,
                city_state_zip = $5, phone = $6, email = $7, website = $8,
                timezone = $9, locale = $10, date_format = $11,
                postal_address = $12, registration_number = $13, tagline = $14
          WHERE id = $15`,
        [name, legalName || name, ein || null, address, cityStateZip, phone, email, website, timezone, locale, dateFormat, postalAddress, registrationNumber, tagline, companyId]
      );
      break;
    }
    case 'appearance': {
      const theme = strVal(patch.theme, beforeAll.appearance.theme, 20);
      if (!['light', 'dark', 'classic', 'slate', 'midnight'].includes(theme)) {
        throw new AccountingError(400, 'theme must be light, dark, classic, slate, or midnight');
      }
      const accentRaw = strVal(patch.accentColor, beforeAll.appearance.accentColor, 16);
      const accentColor = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(accentRaw) ? accentRaw : '#146b60';
      await tx.query(`UPDATE companies SET theme = $1, accent_color = $2 WHERE id = $3`, [theme, accentColor, companyId]);
      if (patch.logoBase64 !== undefined) {
        await upsertSettingKey(tx, companyId, 'branding.logo_base64', strVal(patch.logoBase64, '', 2_000_000));
      }
      if (patch.signatureBase64 !== undefined) {
        await upsertSettingKey(tx, companyId, 'branding.signature_base64', strVal(patch.signatureBase64, '', 2_000_000));
      }
      const nextJson = {
        compactDensity: boolVal(patch.compactDensity, beforeAll.appearance.compactDensity),
        showDocumentWatermark: boolVal(patch.showDocumentWatermark, beforeAll.appearance.showDocumentWatermark),
        brandHeaderStyle: ['classic', 'modern', 'minimal'].includes(patch.brandHeaderStyle)
          ? patch.brandHeaderStyle
          : beforeAll.appearance.brandHeaderStyle,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}appearance`, JSON.stringify(nextJson));
      break;
    }
    case 'operations': {
      const next = {
        businessHoursWeekday: strVal(patch.businessHoursWeekday, beforeAll.operations.businessHoursWeekday, 80),
        businessHoursSaturday: strVal(patch.businessHoursSaturday, beforeAll.operations.businessHoursSaturday, 80),
        closedOnSundays: boolVal(patch.closedOnSundays, beforeAll.operations.closedOnSundays),
        defaultJobPriority: ['low', 'normal', 'high', 'urgent'].includes(patch.defaultJobPriority)
          ? patch.defaultJobPriority
          : beforeAll.operations.defaultJobPriority,
        defaultTurnaroundHours: clampNum(patch.defaultTurnaroundHours, 1, 720, beforeAll.operations.defaultTurnaroundHours),
        autoAssignJobs: boolVal(patch.autoAssignJobs, beforeAll.operations.autoAssignJobs),
        defaultDeliveryMethod: ['pickup', 'local_delivery', 'courier'].includes(patch.defaultDeliveryMethod)
          ? patch.defaultDeliveryMethod
          : beforeAll.operations.defaultDeliveryMethod,
        requireCustomerPoForCreditJobs: boolVal(
          patch.requireCustomerPoForCreditJobs,
          beforeAll.operations.requireCustomerPoForCreditJobs
        ),
        allowWalkInQuickJobs: boolVal(patch.allowWalkInQuickJobs, beforeAll.operations.allowWalkInQuickJobs),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}operations`, JSON.stringify(next));
      break;
    }
    case 'financialYears': {
      const fyMonth = clampNum(patch.fiscalYearStartMonth, 1, 12, beforeAll.financialYears.fiscalYearStartMonth);
      await tx.query(`UPDATE companies SET fiscal_year_start_month = $1 WHERE id = $2`, [Math.trunc(fyMonth), companyId]);
      if (patch.closingDate !== undefined) {
        const closingDate = strVal(patch.closingDate, '', 10);
        if (closingDate && !/^\d{4}-\d{2}-\d{2}$/.test(closingDate)) {
          throw new AccountingError(400, 'closingDate must be YYYY-MM-DD or empty');
        }
        await upsertSettingKey(tx, companyId, 'closing_date', closingDate);
      }
      if (patch.enforcePeriodChecklist !== undefined) {
        await upsertSettingKey(
          tx,
          companyId,
          'period_close.enforce_checklist',
          boolVal(patch.enforcePeriodChecklist, true) ? 'true' : 'false'
        );
      }
      const next = {
        autoLockClosedPeriods: boolVal(patch.autoLockClosedPeriods, beforeAll.financialYears.autoLockClosedPeriods),
        yearEndRetainedEarningsAccountCode: strVal(
          patch.yearEndRetainedEarningsAccountCode,
          beforeAll.financialYears.yearEndRetainedEarningsAccountCode,
          24
        ) || '3200',
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}financialYears`, JSON.stringify(next));
      break;
    }
    case 'currencies': {
      const baseCurrency = strVal(patch.baseCurrency, beforeAll.currencies.baseCurrency, 3).toUpperCase();
      const currencySymbol = strVal(patch.currencySymbol, beforeAll.currencies.currencySymbol, 8) || 'K';
      const decimalPlaces = clampNum(patch.decimalPlaces, 2, 4, beforeAll.currencies.decimalPlaces);
      const roundingMode = patch.roundingMode === 'HALF_UP' ? 'HALF_UP' : patch.roundingMode === 'HALF_EVEN' ? 'HALF_EVEN' : beforeAll.currencies.roundingMode;
      const accountingMethod =
        patch.accountingMethod === 'cash' ? 'cash' : patch.accountingMethod === 'accrual' ? 'accrual' : beforeAll.currencies.accountingMethod;

      if (baseCurrency.length !== 3) {
        throw new AccountingError(400, 'baseCurrency must be a 3-letter ISO currency code');
      }
      if (baseCurrency !== companyRow.base_currency || accountingMethod !== companyRow.accounting_method) {
        const postedRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM journal_transactions WHERE company_id = $1`,
          [companyId]
        );
        if (Number(postedRes.rows[0]?.cnt ?? 0) > 0) {
          throw new AccountingError(
            409,
            'Cannot change base currency or accounting method after journal entries have been posted.',
            'LEDGER_LOCKED_SETTING'
          );
        }
      }
      await tx.query(
        `UPDATE companies
            SET base_currency = $1, currency_symbol = $2, decimal_places = $3,
                rounding_mode = $4, accounting_method = $5
          WHERE id = $6`,
        [baseCurrency, currencySymbol, Math.trunc(decimalPlaces), roundingMode, accountingMethod, companyId]
      );
      const next = {
        allowMultiCurrency: boolVal(patch.allowMultiCurrency, beforeAll.currencies.allowMultiCurrency),
        autoApplyLatestFxRate: boolVal(patch.autoApplyLatestFxRate, beforeAll.currencies.autoApplyLatestFxRate),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}currencies`, JSON.stringify(next));
      break;
    }
    case 'chartOfAccounts': {
      const depositId = strVal(patch.defaultDepositAccountId, beforeAll.chartOfAccounts.defaultDepositAccountId, 24);
      const walletCode = strVal(patch.walletLiabilityAccountCode, beforeAll.chartOfAccounts.walletLiabilityAccountCode, 24) || '2310';
      await upsertSettingKey(tx, companyId, 'company.default_bank_account_id', depositId);
      await upsertSettingKey(tx, companyId, 'wallet_liability_account_code', walletCode);
      const next = {
        defaultDepositAccountId: depositId,
        defaultArAccountCode: strVal(patch.defaultArAccountCode, beforeAll.chartOfAccounts.defaultArAccountCode, 24) || '1100',
        defaultApAccountCode: strVal(patch.defaultApAccountCode, beforeAll.chartOfAccounts.defaultApAccountCode, 24) || '2000',
        defaultSalesAccountCode: strVal(patch.defaultSalesAccountCode, beforeAll.chartOfAccounts.defaultSalesAccountCode, 24) || '4000',
        defaultCogsAccountCode: strVal(patch.defaultCogsAccountCode, beforeAll.chartOfAccounts.defaultCogsAccountCode, 24) || '5000',
        defaultInventoryAccountCode: strVal(patch.defaultInventoryAccountCode, beforeAll.chartOfAccounts.defaultInventoryAccountCode, 24) || '1200',
        defaultTaxPayableAccountCode: strVal(patch.defaultTaxPayableAccountCode, beforeAll.chartOfAccounts.defaultTaxPayableAccountCode, 24) || '2200',
        walletLiabilityAccountCode: walletCode,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}chartOfAccounts`, JSON.stringify(next));
      break;
    }
    case 'paymentDetails': {
      const terms = strVal(patch.defaultPaymentTerms, beforeAll.paymentDetails.defaultPaymentTerms, 64) || 'Due on Receipt';
      await upsertSettingKey(tx, companyId, 'company.default_payment_terms', terms);
      const am = patch.acceptedMethods || {};
      const next = {
        defaultPaymentTerms: terms,
        acceptedMethods: {
          cash: boolVal(am.cash, beforeAll.paymentDetails.acceptedMethods.cash),
          mobile_money: boolVal(am.mobile_money, beforeAll.paymentDetails.acceptedMethods.mobile_money),
          card: boolVal(am.card, beforeAll.paymentDetails.acceptedMethods.card),
          bank_transfer: boolVal(am.bank_transfer, beforeAll.paymentDetails.acceptedMethods.bank_transfer),
          wallet: boolVal(am.wallet, beforeAll.paymentDetails.acceptedMethods.wallet),
          on_account: boolVal(am.on_account, beforeAll.paymentDetails.acceptedMethods.on_account),
        },
        defaultPaymentInstructions: strVal(
          patch.defaultPaymentInstructions,
          beforeAll.paymentDetails.defaultPaymentInstructions,
          500
        ),
        paymentReferenceFormat: strVal(
          patch.paymentReferenceFormat,
          beforeAll.paymentDetails.paymentReferenceFormat,
          80
        ),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}paymentDetails`, JSON.stringify(next));
      break;
    }
    case 'discountsTax': {
      const rate = clampNum(patch.salesTaxRate, 0, 100, beforeAll.discountsTax.salesTaxRate);
      const taxCode = strVal(patch.defaultTaxCode, beforeAll.discountsTax.defaultTaxCode, 40);
      await tx.query(`UPDATE companies SET sales_tax_rate = $1 WHERE id = $2`, [rate, companyId]);
      await upsertSettingKey(tx, companyId, 'documents.default_tax_code', taxCode);
      const next = {
        salesTaxRate: rate,
        defaultTaxCode: taxCode,
        taxCalculationMode: patch.taxCalculationMode === 'inclusive' ? 'inclusive' : 'exclusive',
        allowLineDiscounts: boolVal(patch.allowLineDiscounts, beforeAll.discountsTax.allowLineDiscounts),
        maxCashierDiscountPercent: clampNum(
          patch.maxCashierDiscountPercent,
          0,
          100,
          beforeAll.discountsTax.maxCashierDiscountPercent
        ),
        maxManagerDiscountPercent: clampNum(
          patch.maxManagerDiscountPercent,
          0,
          100,
          beforeAll.discountsTax.maxManagerDiscountPercent
        ),
        stackPromotionsWithReferral: boolVal(
          patch.stackPromotionsWithReferral,
          beforeAll.discountsTax.stackPromotionsWithReferral
        ),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}discountsTax`, JSON.stringify(next));
      break;
    }
    case 'production': {
      const extraTyping = clampNum(
        patch.extraTypingFinishingPerPage,
        0,
        1_000_000,
        beforeAll.production.extraTypingFinishingPerPage
      );
      const perSheet = clampNum(
        patch.manualSellingPricePerSheet,
        0,
        1_000_000,
        beforeAll.production.manualSellingPricePerSheet
      );
      await upsertSettingKey(tx, companyId, 'printing.extra_typing_finishing_per_page', String(extraTyping));
      await upsertSettingKey(tx, companyId, 'printing.manual_selling_price_per_sheet', String(perSheet));
      const assessmentTypes = Array.isArray(patch.assessmentTypes)
        ? patch.assessmentTypes
            .slice(0, 50)
            .map((a: any, idx: number) => ({
              id: strVal(a?.id, `assess_${Date.now()}_${idx + 1}`, 64).replace(/[^a-zA-Z0-9_-]/g, '_') || `assess_${idx + 1}`,
              name: strVal(a?.name, '', 120).trim(),
              pagesPerLearner: Math.trunc(clampNum(a?.pagesPerLearner, 1, 10_000, 4)),
              amountPerLearner: clampNum(a?.amountPerLearner, 0, 100_000_000, 0),
            }))
            .filter((a: any) => a.name.length > 0)
        : beforeAll.production.assessmentTypes;
      const next = {
        defaultWastageAllowancePct: clampNum(
          patch.defaultWastageAllowancePct,
          0,
          100,
          beforeAll.production.defaultWastageAllowancePct
        ),
        requireBomCheckBeforeStart: boolVal(
          patch.requireBomCheckBeforeStart,
          beforeAll.production.requireBomCheckBeforeStart
        ),
        requireQcBeforeCompletion: boolVal(
          patch.requireQcBeforeCompletion,
          beforeAll.production.requireQcBeforeCompletion
        ),
        qcSampleRatePct: clampNum(patch.qcSampleRatePct, 0, 100, beforeAll.production.qcSampleRatePct),
        defaultExamTeacherCopies: Math.trunc(
          clampNum(patch.defaultExamTeacherCopies, 0, 50, beforeAll.production.defaultExamTeacherCopies)
        ),
        autoConsumeMaterialOnCompletion: boolVal(
          patch.autoConsumeMaterialOnCompletion,
          beforeAll.production.autoConsumeMaterialOnCompletion
        ),
        jobCostingMethod: patch.jobCostingMethod === 'standard' ? 'standard' : 'actual',
        extraTypingFinishingPerPage: extraTyping,
        manualSellingPricePerSheet: perSheet,
        assessmentTypes,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}production`, JSON.stringify(next));
      break;
    }
    case 'pdfTemplates': {
      const accentRaw = strVal(patch.accentColor, beforeAll.pdfTemplates.accentColor, 16);
      const accentColor = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(accentRaw)
        ? accentRaw
        : beforeAll.pdfTemplates.accentColor;
      const defaultFooterText = strVal(patch.defaultFooterText, beforeAll.pdfTemplates.defaultFooterText, 500);
      await upsertSettingKey(tx, companyId, 'documents.footer_text', defaultFooterText);
      const ed = patch.enabledDocuments || {};
      const next = {
        engine: ['Standard', 'Advanced', 'Custom', 'Classic', 'Modern', 'Professional', 'Clean'].includes(patch.engine)
          ? patch.engine
          : beforeAll.pdfTemplates.engine,
        accentColor,
        fontFamily: ['Helvetica', 'Courier', 'Times-Roman', 'Comic Sans MS'].includes(patch.fontFamily)
          ? patch.fontFamily
          : beforeAll.pdfTemplates.fontFamily,
        companyNameFontSize: clampNum(patch.companyNameFontSize, 12, 32, beforeAll.pdfTemplates.companyNameFontSize),
        bodyFontSize: clampNum(patch.bodyFontSize, 9, 16, beforeAll.pdfTemplates.bodyFontSize),
        logoWidth: clampNum(patch.logoWidth, 80, 220, beforeAll.pdfTemplates.logoWidth),
        showCompanyLogo: boolVal(patch.showCompanyLogo, beforeAll.pdfTemplates.showCompanyLogo),
        showSignature: boolVal(patch.showSignature, beforeAll.pdfTemplates.showSignature),
        showPaymentTerms: boolVal(patch.showPaymentTerms, beforeAll.pdfTemplates.showPaymentTerms),
        showDueDate: boolVal(patch.showDueDate, beforeAll.pdfTemplates.showDueDate),
        showOutstandingAndWalletBalances: boolVal(
          patch.showOutstandingAndWalletBalances,
          beforeAll.pdfTemplates.showOutstandingAndWalletBalances
        ),
        showAccountSummary: boolVal(patch.showAccountSummary, beforeAll.pdfTemplates.showAccountSummary),
        showConversionHistory: boolVal(patch.showConversionHistory, beforeAll.pdfTemplates.showConversionHistory),
        defaultFooterText,
        enabledDocuments: {
          quotation: boolVal(ed.quotation, beforeAll.pdfTemplates.enabledDocuments.quotation),
          invoice: boolVal(ed.invoice, beforeAll.pdfTemplates.enabledDocuments.invoice),
          receipt: boolVal(ed.receipt, beforeAll.pdfTemplates.enabledDocuments.receipt),
          deliveryNote: boolVal(ed.deliveryNote, beforeAll.pdfTemplates.enabledDocuments.deliveryNote),
          creditNote: boolVal(ed.creditNote, beforeAll.pdfTemplates.enabledDocuments.creditNote),
          purchaseOrder: boolVal(ed.purchaseOrder, beforeAll.pdfTemplates.enabledDocuments.purchaseOrder),
        },
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}pdfTemplates`, JSON.stringify(next));
      break;
    }
    case 'documentNumbering': {
      const unifiedDesign =
        patch.unifiedDesign !== undefined
          ? normalizeUnifiedDesign(patch.unifiedDesign)
          : normalizeUnifiedDesign(beforeAll.documentNumbering.unifiedDesign);
      const invoicePrefix = strVal(patch.invoicePrefix, beforeAll.documentNumbering.invoicePrefix, 16).toUpperCase() || 'INV';
      await upsertSettingKey(tx, companyId, 'documents.invoice_number_prefix', invoicePrefix);
      await upsertSettingKey(tx, companyId, 'documents.unified_numbering_design', unifiedDesign);
      const term = patch.documentTerminology || {};
      const next = {
        unifiedDesign,
        invoicePrefix,
        salesReceiptPrefix: strVal(patch.salesReceiptPrefix, beforeAll.documentNumbering.salesReceiptPrefix, 16).toUpperCase() || 'SR',
        quotePrefix: strVal(patch.quotePrefix, beforeAll.documentNumbering.quotePrefix, 16).toUpperCase() || 'EST',
        creditNotePrefix: strVal(patch.creditNotePrefix, beforeAll.documentNumbering.creditNotePrefix, 16).toUpperCase() || 'CM',
        receiptPrefix: strVal(patch.receiptPrefix, beforeAll.documentNumbering.receiptPrefix, 16).toUpperCase() || 'RCP',
        deliveryNotePrefix: strVal(patch.deliveryNotePrefix, beforeAll.documentNumbering.deliveryNotePrefix, 16).toUpperCase() || 'DN',
        purchaseOrderPrefix: strVal(patch.purchaseOrderPrefix, beforeAll.documentNumbering.purchaseOrderPrefix, 16).toUpperCase() || 'PO',
        billPrefix: strVal(patch.billPrefix, beforeAll.documentNumbering.billPrefix, 16).toUpperCase() || 'BILL',
        jobPrefix: strVal(patch.jobPrefix, beforeAll.documentNumbering.jobPrefix, 16).toUpperCase() || 'JOB',
        posPrefix: strVal(patch.posPrefix, beforeAll.documentNumbering.posPrefix, 16).toUpperCase() || 'POS',
        zeroPadding: Math.trunc(clampNum(patch.zeroPadding, 3, 8, beforeAll.documentNumbering.zeroPadding)),
        resetYearly: boolVal(patch.resetYearly, beforeAll.documentNumbering.resetYearly),
        quoteValidityDays: Math.trunc(clampNum(patch.quoteValidityDays, 1, 365, beforeAll.documentNumbering.quoteValidityDays)),
        enableQrVerification: boolVal(patch.enableQrVerification, beforeAll.documentNumbering.enableQrVerification),
        documentTerminology: {
          quoteLabel: strVal(term.quoteLabel, beforeAll.documentNumbering.documentTerminology.quoteLabel, 40) || 'Quotation',
          invoiceLabel: strVal(term.invoiceLabel, beforeAll.documentNumbering.documentTerminology.invoiceLabel, 40) || 'Invoice',
          receiptLabel: strVal(term.receiptLabel, beforeAll.documentNumbering.documentTerminology.receiptLabel, 40) || 'Receipt',
          deliveryNoteLabel:
            strVal(term.deliveryNoteLabel, beforeAll.documentNumbering.documentTerminology.deliveryNoteLabel, 40) || 'Delivery Note',
        },
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}documentNumbering`, JSON.stringify(next));
      break;
    }
    case 'referral': {
      const next = {
        enabled: boolVal(patch.enabled, beforeAll.referral.enabled),
        // Locked non-negotiable business invariants (5% new-customer discount, 5% referrer reward, spend-only wallet)
        refereeDiscountPercent: 5,
        referrerRewardPercent: 5,
        walletSpendOnly: true as const,
        walletNonWithdrawable: true as const,
        minQualifyingSpend: clampNum(patch.minQualifyingSpend, 0, 10_000_000, beforeAll.referral.minQualifyingSpend),
        maxReferrerRewardPerOrder:
          patch.maxReferrerRewardPerOrder === null || patch.maxReferrerRewardPerOrder === ''
            ? null
            : clampNum(patch.maxReferrerRewardPerOrder, 0, 10_000_000, 100),
        maxRefereeDiscountPerOrder:
          patch.maxRefereeDiscountPerOrder === null || patch.maxRefereeDiscountPerOrder === ''
            ? null
            : clampNum(patch.maxRefereeDiscountPerOrder, 0, 10_000_000, 100),
        attributionWindowDays: Math.trunc(
          clampNum(patch.attributionWindowDays, 1, 365, beforeAll.referral.attributionWindowDays)
        ),
        rewardApprovalThreshold:
          patch.rewardApprovalThreshold === null || patch.rewardApprovalThreshold === ''
            ? null
            : clampNum(patch.rewardApprovalThreshold, 0, 10_000_000, 250),
        requireFirstOrderOnly: boolVal(patch.requireFirstOrderOnly, beforeAll.referral.requireFirstOrderOnly),
        preventSelfReferral: boolVal(patch.preventSelfReferral, beforeAll.referral.preventSelfReferral),
        rewardTrigger: patch.rewardTrigger === 'on_invoiced' ? 'on_invoiced' : 'on_paid',
        eligibleItemTypes: Array.isArray(patch.eligibleItemTypes)
          ? patch.eligibleItemTypes.map((s: any) => String(s)).filter(Boolean)
          : beforeAll.referral.eligibleItemTypes,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}referral`, JSON.stringify(next));
      break;
    }
    case 'ai': {
      const next = {
        ocrConfidenceThreshold: clampNum(patch.ocrConfidenceThreshold, 0.1, 0.99, beforeAll.ai.ocrConfidenceThreshold),
        ocrAutoCreateDraft: boolVal(patch.ocrAutoCreateDraft, beforeAll.ai.ocrAutoCreateDraft),
        ocrRetentionDays: Math.trunc(clampNum(patch.ocrRetentionDays, 7, 3650, beforeAll.ai.ocrRetentionDays)),
        anomalyWastageThresholdPct: clampNum(
          patch.anomalyWastageThresholdPct,
          1,
          100,
          beforeAll.ai.anomalyWastageThresholdPct
        ),
        anomalyNegativeMarginAlert: boolVal(patch.anomalyNegativeMarginAlert, beforeAll.ai.anomalyNegativeMarginAlert),
        anomalyOverdueDaysThreshold: Math.trunc(
          clampNum(patch.anomalyOverdueDaysThreshold, 1, 365, beforeAll.ai.anomalyOverdueDaysThreshold)
        ),
        aiMemoryAutoIndex: boolVal(patch.aiMemoryAutoIndex, beforeAll.ai.aiMemoryAutoIndex),
        // Locked safety invariants
        aiMemoryContextOnly: true,
        aiMakerCheckerEnforced: true,
        aiAbstainWhenUngrounded: true,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}ai`, JSON.stringify(next));
      break;
    }
    case 'salesPos': {
      const prev = beforeAll.salesPos;
      const itemPictureDisplayMode = (ITEM_PICTURE_DISPLAY_MODES as readonly string[]).includes(
        String(patch.itemPictureDisplayMode ?? '')
      )
        ? patch.itemPictureDisplayMode
        : prev.itemPictureDisplayMode;
      const posPictureLayout = (POS_PICTURE_LAYOUTS as readonly string[]).includes(
        String(patch.posPictureLayout ?? '')
      )
        ? patch.posPictureLayout
        : prev.posPictureLayout;
      const next = {
        defaultWalkInName: strVal(patch.defaultWalkInName, prev.defaultWalkInName, 120) || 'Walk-In Cash Customer',
        defaultReceiptCopies: Math.trunc(clampNum(patch.defaultReceiptCopies, 1, 5, prev.defaultReceiptCopies)),
        autoPrintReceipt: boolVal(patch.autoPrintReceipt, prev.autoPrintReceipt),
        defaultSendWhatsAppReceipt: boolVal(patch.defaultSendWhatsAppReceipt, prev.defaultSendWhatsAppReceipt),
        allowDiscountOverrideInPos: boolVal(patch.allowDiscountOverrideInPos, prev.allowDiscountOverrideInPos),
        allowPriceOverrideInPos: boolVal(patch.allowPriceOverrideInPos, prev.allowPriceOverrideInPos),
        requireShiftOpenForPos: boolVal(patch.requireShiftOpenForPos, prev.requireShiftOpenForPos),
        barcodeScanAutoAdd: boolVal(patch.barcodeScanAutoAdd, prev.barcodeScanAutoAdd),
        allowSplitPayments: boolVal(patch.allowSplitPayments, prev.allowSplitPayments),
        itemPictureDisplayMode,
        posPictureLayout,
        showMissingPicturePlaceholder: boolVal(
          patch.showMissingPicturePlaceholder,
          prev.showMissingPicturePlaceholder
        ),
        autoOptimizeItemPictures: boolVal(
          patch.autoOptimizeItemPictures,
          prev.autoOptimizeItemPictures
        ),
        showPicturesInPosVariantPicker: boolVal(
          patch.showPicturesInPosVariantPicker,
          prev.showPicturesInPosVariantPicker
        ),
        posItemsPerRow: Math.trunc(clampNum(patch.posItemsPerRow, 2, 6, prev.posItemsPerRow ?? 3)),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}salesPos`, JSON.stringify(next));
      break;
    }
    case 'customersSuppliers': {
      const prev = beforeAll.customersSuppliers;
      const cls = ['individual', 'retail', 'corporate', 'school', 'wholesale', 'government', 'ngo', 'reseller'].includes(patch.defaultCustomerClassification)
        ? patch.defaultCustomerClassification
        : prev.defaultCustomerClassification;
      const next = {
        defaultCustomerCreditLimit: clampNum(patch.defaultCustomerCreditLimit, 0, 100_000_000, prev.defaultCustomerCreditLimit),
        defaultCustomerTerms: strVal(patch.defaultCustomerTerms, prev.defaultCustomerTerms, 64) || 'Due on Receipt',
        defaultSupplierTerms: strVal(patch.defaultSupplierTerms, prev.defaultSupplierTerms, 64) || 'Net 30',
        defaultCustomerClassification: cls,
        enforceCreditLimitOnInvoices: boolVal(patch.enforceCreditLimitOnInvoices, prev.enforceCreditLimitOnInvoices),
        allowSchoolDepartmentSplitBilling: boolVal(patch.allowSchoolDepartmentSplitBilling, prev.allowSchoolDepartmentSplitBilling),
        autoCreateCustomerWallet: boolVal(patch.autoCreateCustomerWallet, prev.autoCreateCustomerWallet),
        requireSupplierTaxId: boolVal(patch.requireSupplierTaxId, prev.requireSupplierTaxId),
        sigDefaultAnnualInterestPct: clampNum(
          patch.sigDefaultAnnualInterestPct,
          0,
          100,
          prev.sigDefaultAnnualInterestPct ?? 20
        ),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}customersSuppliers`, JSON.stringify(next));
      if (patch.sigDefaultAnnualInterestPct !== undefined) {
        await tx.query(
          `UPDATE customer_agreement_template_versions
              SET interest_rate_annual_pct = $2
            WHERE company_id = $1 AND version_number = 2 AND interest_method = 'simple_annual_365'`,
          [companyId, next.sigDefaultAnnualInterestPct]
        );
      }
      break;
    }
    case 'transactionPolicies': {
      const prev = beforeAll.transactionPolicies;
      const order = ['oldest_first', 'largest_first', 'manual'].includes(patch.paymentAllocationOrder)
        ? patch.paymentAllocationOrder
        : prev.paymentAllocationOrder;
      const next = {
        allowCreditSales: boolVal(patch.allowCreditSales, prev.allowCreditSales),
        paymentAllocationOrder: order,
        allowInvoiceCancellationBeforePayment: boolVal(patch.allowInvoiceCancellationBeforePayment, prev.allowInvoiceCancellationBeforePayment),
        requireApprovalForRefunds: boolVal(patch.requireApprovalForRefunds, prev.requireApprovalForRefunds),
        refundWindowDays: Math.trunc(clampNum(patch.refundWindowDays, 0, 365, prev.refundWindowDays)),
        voidWindowDays: Math.trunc(clampNum(patch.voidWindowDays, 0, 365, prev.voidWindowDays)),
        requireReasonOnReversal: boolVal(patch.requireReasonOnReversal, prev.requireReasonOnReversal),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}transactionPolicies`, JSON.stringify(next));
      break;
    }
    case 'inventory': {
      const prev = beforeAll.inventory;
      const posting = ['immediate_issue', 'on_completion'].includes(patch.defaultConsumptionPosting)
        ? patch.defaultConsumptionPosting
        : prev.defaultConsumptionPosting;
      const next = {
        valuationMethod: 'fifo' as const,
        allowNegativeStock: boolVal(patch.allowNegativeStock, prev.allowNegativeStock),
        defaultLowStockThreshold: Math.trunc(clampNum(patch.defaultLowStockThreshold, 0, 1_000_000, prev.defaultLowStockThreshold)),
        defaultReorderPoint: Math.trunc(clampNum(patch.defaultReorderPoint, 0, 1_000_000, prev.defaultReorderPoint)),
        enforceStockCountApproval: boolVal(patch.enforceStockCountApproval, prev.enforceStockCountApproval),
        autoClassifyConsumables: boolVal(patch.autoClassifyConsumables, prev.autoClassifyConsumables),
        defaultConsumptionPosting: posting,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}inventory`, JSON.stringify(next));
      break;
    }
    case 'locations': {
      const prev = beforeAll.locations;
      const next = {
        defaultWarehouseCode: strVal(patch.defaultWarehouseCode, prev.defaultWarehouseCode, 32).toUpperCase() || 'MAIN',
        requireLocationOnTransfers: boolVal(patch.requireLocationOnTransfers, prev.requireLocationOnTransfers),
        allowCrossLocationFulfillment: boolVal(patch.allowCrossLocationFulfillment, prev.allowCrossLocationFulfillment),
        multiSiteEnabled: boolVal(patch.multiSiteEnabled, prev.multiSiteEnabled),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}locations`, JSON.stringify(next));
      break;
    }
    case 'finishing': {
      const prev = beforeAll.finishing;
      const next = {
        requireFinishingApprovalForCustom: boolVal(patch.requireFinishingApprovalForCustom, prev.requireFinishingApprovalForCustom),
        defaultFinishingTurnaroundHours: Math.trunc(clampNum(patch.defaultFinishingTurnaroundHours, 1, 720, prev.defaultFinishingTurnaroundHours)),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}finishing`, JSON.stringify(next));
      break;
    }
    case 'profitMarkups': {
      const prev = beforeAll.profitMarkups;
      const method = patch.defaultCalculationMethod === 'gross_margin' ? 'gross_margin' : 'cost_plus';
      const next = {
        defaultGlobalMarkupPct: clampNum(patch.defaultGlobalMarkupPct, 0, 1000, prev.defaultGlobalMarkupPct),
        defaultCalculationMethod: patch.defaultCalculationMethod !== undefined ? method : prev.defaultCalculationMethod,
        allowLineItemMarkupOverride: boolVal(patch.allowLineItemMarkupOverride, prev.allowLineItemMarkupOverride),
        warnBelowTargetMargin: boolVal(patch.warnBelowTargetMargin, prev.warnBelowTargetMargin),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}profitMarkups`, JSON.stringify(next));
      break;
    }
    case 'pricingRules': {
      const prev = beforeAll.pricingRules;
      const precedence = [
        'deterministic_7_tier',
        'customer_specific',
        'tier_volume',
        'product_rule',
        'markup_default',
        'lowest_price',
      ].includes(patch.pricingPrecedence)
        ? patch.pricingPrecedence
        : prev.pricingPrecedence;
      const stacking = [
        'highest_precedence',
        'best_for_customer',
        'stack_compatible',
        'no_stacking',
      ].includes(patch.discountStackingPolicy)
        ? patch.discountStackingPolicy
        : prev.discountStackingPolicy;
      const promoCompat = [
        'exclusive',
        'stack_with_segment',
        'stack_with_volume',
        'stack_all_capped',
      ].includes(patch.promotionCompatibility)
        ? patch.promotionCompatibility
        : prev.promotionCompatibility;
      const qtyPolicy = [
        'apply_best_tier',
        'apply_matching_bracket',
        'disabled',
      ].includes(patch.quantityDiscountPolicy)
        ? patch.quantityDiscountPolicy
        : prev.quantityDiscountPolicy;
      const defaultBehavior = [
        'standard_price',
        'cost_plus_markup',
        'require_price_list',
      ].includes(patch.defaultPricingBehavior)
        ? patch.defaultPricingBehavior
        : prev.defaultPricingBehavior;
      const branchInherit = [
        'inherit_head_office',
        'allow_branch_override',
      ].includes(patch.branchPolicyInheritance)
        ? patch.branchPolicyInheritance
        : prev.branchPolicyInheritance;
      const allowedRoles = ['Administrator', 'Accountant', 'Bookkeeper', 'ProductionManager'];
      const nextRoles = Array.isArray(patch.exceptionalPricingRoles)
        ? Array.from(new Set(patch.exceptionalPricingRoles.filter((r: unknown) => typeof r === 'string' && allowedRoles.includes(r))))
        : prev.exceptionalPricingRoles;
      const adjOrder = ['before_discount', 'after_discount'].includes(patch.adjustmentApplicationOrder)
        ? patch.adjustmentApplicationOrder
        : prev.adjustmentApplicationOrder || 'before_discount';
      const effFrom =
        patch.policyEffectiveFrom === null || patch.policyEffectiveFrom === ''
          ? null
          : typeof patch.policyEffectiveFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(patch.policyEffectiveFrom.trim())
          ? patch.policyEffectiveFrom.trim()
          : prev.policyEffectiveFrom ?? null;
      const next = {
        pricingPoliciesActive: boolVal(patch.pricingPoliciesActive, prev.pricingPoliciesActive),
        enforceMinimumSellingPrice: boolVal(patch.enforceMinimumSellingPrice, prev.enforceMinimumSellingPrice),
        defaultMinimumMarginPct: clampNum(patch.defaultMinimumMarginPct, 0, 99, prev.defaultMinimumMarginPct),
        pricingPrecedence: precedence,
        blockBelowCostSales: boolVal(patch.blockBelowCostSales, prev.blockBelowCostSales),
        allowBelowCostWithApproval: boolVal(patch.allowBelowCostWithApproval, prev.allowBelowCostWithApproval),
        discountStackingPolicy: stacking,
        adjustmentApplicationOrder: adjOrder,
        maxStackedDiscountPct: clampNum(patch.maxStackedDiscountPct, 0, 100, prev.maxStackedDiscountPct),
        allowManualDiscounts: boolVal(patch.allowManualDiscounts, prev.allowManualDiscounts ?? true),
        maxManualDiscountPct: clampNum(patch.maxManualDiscountPct, 0, 100, prev.maxManualDiscountPct ?? 25),
        allowManualPriceOverrides: boolVal(patch.allowManualPriceOverrides, prev.allowManualPriceOverrides ?? true),
        promotionCompatibility: promoCompat,
        quantityDiscountPolicy: qtyPolicy,
        approvalThresholdDiscountPct: clampNum(patch.approvalThresholdDiscountPct, 0, 100, prev.approvalThresholdDiscountPct),
        approvalThresholdPriceReductionPct: clampNum(patch.approvalThresholdPriceReductionPct, 0, 100, prev.approvalThresholdPriceReductionPct ?? 15),
        approvalThresholdBelowMarginPct: clampNum(patch.approvalThresholdBelowMarginPct, 0, 99, prev.approvalThresholdBelowMarginPct),
        requireMakerCheckerForApprovals: boolVal(patch.requireMakerCheckerForApprovals, prev.requireMakerCheckerForApprovals),
        exceptionalPricingRoles: nextRoles.length > 0 ? nextRoles : ['Administrator'],
        defaultPricingBehavior: defaultBehavior,
        branchPolicyInheritance: branchInherit,
        policyEffectiveFrom: effFrom,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}pricingRules`, JSON.stringify(next));
      break;
    }
    case 'transport': {
      const prev = beforeAll.transport;
      const method = ['flat_per_job', 'per_km', 'per_kg', 'percent_of_subtotal', 'zone'].includes(patch.defaultAllocationMethod)
        ? patch.defaultAllocationMethod
        : prev.defaultAllocationMethod;
      const next = {
        enableTransportAllocation: boolVal(patch.enableTransportAllocation, prev.enableTransportAllocation),
        defaultAllocationMethod: method,
        allocateTransportToJobCost: boolVal(patch.allocateTransportToJobCost, prev.allocateTransportToJobCost),
        defaultDeliveryFee: clampNum(patch.defaultDeliveryFee, 0, 10_000_000, prev.defaultDeliveryFee),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}transport`, JSON.stringify(next));
      break;
    }
    case 'notifications': {
      const prev = beforeAll.notifications;
      const ev = patch.eventTriggers || {};
      const next = {
        enableEmailNotifications: boolVal(patch.enableEmailNotifications, prev.enableEmailNotifications),
        enableSmsNotifications: boolVal(patch.enableSmsNotifications, prev.enableSmsNotifications),
        enableWhatsAppNotifications: boolVal(patch.enableWhatsAppNotifications, prev.enableWhatsAppNotifications),
        senderName: strVal(patch.senderName, prev.senderName, 120),
        senderEmail: strVal(patch.senderEmail, prev.senderEmail, 255),
        replyToEmail: strVal(patch.replyToEmail, prev.replyToEmail, 255),
        whatsappBusinessNumber: strVal(patch.whatsappBusinessNumber, prev.whatsappBusinessNumber, 40),
        quietHoursStart: strVal(patch.quietHoursStart, prev.quietHoursStart, 8) || '21:00',
        quietHoursEnd: strVal(patch.quietHoursEnd, prev.quietHoursEnd, 8) || '07:00',
        eventTriggers: {
          invoice_issued: boolVal(ev.invoice_issued, Boolean(prev.eventTriggers?.invoice_issued)),
          payment_received: boolVal(ev.payment_received, Boolean(prev.eventTriggers?.payment_received)),
          invoice_overdue: boolVal(ev.invoice_overdue, Boolean(prev.eventTriggers?.invoice_overdue)),
          quote_sent: boolVal(ev.quote_sent, Boolean(prev.eventTriggers?.quote_sent)),
          job_ready: boolVal(ev.job_ready, Boolean(prev.eventTriggers?.job_ready)),
          approval_required: boolVal(ev.approval_required, Boolean(prev.eventTriggers?.approval_required)),
          low_stock_alert: boolVal(ev.low_stock_alert, Boolean(prev.eventTriggers?.low_stock_alert)),
          daily_digest: boolVal(ev.daily_digest, Boolean(prev.eventTriggers?.daily_digest)),
        },
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}notifications`, JSON.stringify(next));
      break;
    }
    case 'integrations': {
      const prev = beforeAll.integrations;
      const smsProvider = patch.smsProvider === 'disabled' ? 'disabled' : patch.smsProvider === 'twilio' ? 'twilio' : prev.smsProvider;
      const bankFeedProvider = ['manual', 'simplefin', 'ofx'].includes(patch.bankFeedProvider)
        ? patch.bankFeedProvider
        : prev.bankFeedProvider;
      const next = {
        smsProvider,
        smtpHost: strVal(patch.smtpHost, prev.smtpHost, 255),
        smtpPort: Math.trunc(clampNum(patch.smtpPort, 1, 65535, prev.smtpPort)),
        smtpFrom: strVal(patch.smtpFrom, prev.smtpFrom, 255),
        bankFeedProvider,
        webhookUrl: strVal(patch.webhookUrl, prev.webhookUrl, 500),
        apiAccessEnabled: boolVal(patch.apiAccessEnabled, prev.apiAccessEnabled),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}integrations`, JSON.stringify(next));
      break;
    }
    case 'security': {
      const prev = beforeAll.security;
      const next = {
        require2faForAdmins: boolVal(patch.require2faForAdmins, prev.require2faForAdmins),
        minPasswordLength: Math.trunc(clampNum(patch.minPasswordLength, 8, 64, prev.minPasswordLength)),
        requirePasswordComplexity: boolVal(patch.requirePasswordComplexity, prev.requirePasswordComplexity),
        sessionTimeoutMinutes: Math.trunc(clampNum(patch.sessionTimeoutMinutes, 15, 10080, prev.sessionTimeoutMinutes)),
        maxFailedLoginAttempts: Math.trunc(clampNum(patch.maxFailedLoginAttempts, 3, 20, prev.maxFailedLoginAttempts)),
        auditHashVerificationEnabled: boolVal(patch.auditHashVerificationEnabled, prev.auditHashVerificationEnabled),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}security`, JSON.stringify(next));
      break;
    }
    case 'privacy': {
      const prev = beforeAll.privacy;
      const bankFormat =
        patch.payrollBankClearingFormat === 'txt' || patch.payrollBankClearingFormat === 'csv'
          ? patch.payrollBankClearingFormat
          : prev.payrollBankClearingFormat || 'csv';
      const next = {
        financialRetentionYears: Math.trunc(clampNum(patch.financialRetentionYears, 1, 30, prev.financialRetentionYears)),
        auditRetentionYears: Math.trunc(clampNum(patch.auditRetentionYears, 1, 30, prev.auditRetentionYears)),
        communicationLogRetentionDays: Math.trunc(clampNum(patch.communicationLogRetentionDays, 30, 3650, prev.communicationLogRetentionDays)),
        enforceMarketingOptInConsent: boolVal(patch.enforceMarketingOptInConsent, prev.enforceMarketingOptInConsent),
        privacyNoticeText: strVal(patch.privacyNoticeText, prev.privacyNoticeText, 1000),
        dataControllerEmail: strVal(patch.dataControllerEmail, prev.dataControllerEmail, 255),
        complianceSpecVersion: strVal(patch.complianceSpecVersion, prev.complianceSpecVersion || '2026.1-mw-baseline', 64),
        ownerSignOffAt: patch.ownerSignOffAt === '' ? '' : strVal(patch.ownerSignOffAt, prev.ownerSignOffAt || '', 64),
        ownerSignOffBy: patch.ownerSignOffBy === '' ? '' : strVal(patch.ownerSignOffBy, prev.ownerSignOffBy || '', 120),
        payrollBankClearingFormat: bankFormat,
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}privacy`, JSON.stringify(next));
      break;
    }
    case 'systemAdmin': {
      const prev = beforeAll.systemAdmin;
      const next = {
        autoBackupEnabled: boolVal(patch.autoBackupEnabled, prev.autoBackupEnabled),
        backupFrequencyHours: Math.trunc(clampNum(patch.backupFrequencyHours, 1, 720, prev.backupFrequencyHours)),
        backupRetentionCount: Math.trunc(clampNum(patch.backupRetentionCount, 1, 365, prev.backupRetentionCount)),
        includeAttachmentsInBackup: boolVal(patch.includeAttachmentsInBackup, prev.includeAttachmentsInBackup),
      };
      await upsertSettingKey(tx, companyId, `${SECTION_SETTING_PREFIX}systemAdmin`, JSON.stringify(next));
      break;
    }
    default:
      throw new AccountingError(400, `Unsupported settings section '${section}'`, 'INVALID_SETTINGS_SECTION');
  }

  const { settings: afterAll } = await readMasterSettingsBundle(tx, companyId);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: `SETTINGS_UPD_${section.toUpperCase()}`.slice(0, 40),
    tableName: 'company_settings',
    recordId: companyId,
    oldValues: beforeSection as any,
    newValues: afterAll[section] as any,
  });

  return afterAll;
}

// ---------------------------------------------------------------------------
// Authoritative Cross-Module Server Helpers (Consumed by ERP Services)
// ---------------------------------------------------------------------------

export async function getConfiguredDocPrefix(
  tx: Queryable,
  companyId: number,
  docType:
    | 'invoice'
    | 'sales_receipt'
    | 'quote'
    | 'credit_note'
    | 'receipt'
    | 'delivery_note'
    | 'purchase_order'
    | 'bill'
    | 'job'
    | 'pos',
  fallback: string
): Promise<string> {
  try {
    const kv = await readSettingMap(tx, companyId);
    const docCfg = safeJsonParse(kv.get(`${SECTION_SETTING_PREFIX}documentNumbering`), DEFAULT_MASTER_SETTINGS.documentNumbering);
    const invPrefix = kv.get('documents.invoice_number_prefix');
    switch (docType) {
      case 'invoice':
        return (invPrefix || docCfg.invoicePrefix || fallback).trim() || fallback;
      case 'sales_receipt':
        return (docCfg.salesReceiptPrefix || fallback).trim() || fallback;
      case 'quote':
        return (docCfg.quotePrefix || fallback).trim() || fallback;
      case 'credit_note':
        return (docCfg.creditNotePrefix || fallback).trim() || fallback;
      case 'receipt':
        return (docCfg.receiptPrefix || fallback).trim() || fallback;
      case 'delivery_note':
        return (docCfg.deliveryNotePrefix || fallback).trim() || fallback;
      case 'purchase_order':
        return (docCfg.purchaseOrderPrefix || fallback).trim() || fallback;
      case 'bill':
        return (docCfg.billPrefix || fallback).trim() || fallback;
      case 'job':
        return (docCfg.jobPrefix || fallback).trim() || fallback;
      case 'pos':
        return (docCfg.posPrefix || fallback).trim() || fallback;
      default:
        return fallback;
    }
  } catch {
    return fallback;
  }
}

export async function getConfiguredPaymentTermsDays(
  tx: Queryable,
  companyId: number,
  fallbackDays = 30
): Promise<number> {
  try {
    const kv = await readSettingMap(tx, companyId);
    const label = kv.get('company.default_payment_terms');
    return parsePaymentTermsDays(label, fallbackDays);
  } catch {
    return fallbackDays;
  }
}

export async function getConfiguredOcrThreshold(tx: Queryable, companyId: number): Promise<number> {
  try {
    const kv = await readSettingMap(tx, companyId);
    const aiCfg = safeJsonParse(kv.get(`${SECTION_SETTING_PREFIX}ai`), DEFAULT_MASTER_SETTINGS.ai);
    return clampNum(aiCfg.ocrConfidenceThreshold, 0.1, 0.99, 0.6);
  } catch {
    return 0.6;
  }
}

export async function getConfiguredWastageThresholdPct(tx: Queryable, companyId: number): Promise<number> {
  try {
    const kv = await readSettingMap(tx, companyId);
    const aiCfg = safeJsonParse(kv.get(`${SECTION_SETTING_PREFIX}ai`), DEFAULT_MASTER_SETTINGS.ai);
    return clampNum(aiCfg.anomalyWastageThresholdPct, 1, 100, 10);
  } catch {
    return 10;
  }
}

export interface ConfiguredAiSettings {
  ocrConfidenceThreshold: number;
  ocrAutoCreateDraft: boolean;
  anomalyWastageThresholdPct: number;
  anomalyOverdueDaysThreshold: number;
  anomalyNegativeMarginAlert: boolean;
  aiMemoryAutoIndex: boolean;
}

export async function getConfiguredAiSettings(tx: Queryable, companyId: number): Promise<ConfiguredAiSettings> {
  try {
    const kv = await readSettingMap(tx, companyId);
    const aiCfg = safeJsonParse(kv.get(`${SECTION_SETTING_PREFIX}ai`), DEFAULT_MASTER_SETTINGS.ai);
    return {
      ocrConfidenceThreshold: clampNum(aiCfg.ocrConfidenceThreshold, 0.1, 0.99, 0.6),
      ocrAutoCreateDraft: Boolean(aiCfg.ocrAutoCreateDraft ?? false),
      anomalyWastageThresholdPct: clampNum(aiCfg.anomalyWastageThresholdPct, 1, 100, 10),
      anomalyOverdueDaysThreshold: Math.trunc(clampNum(aiCfg.anomalyOverdueDaysThreshold, 1, 365, 7)),
      anomalyNegativeMarginAlert: aiCfg.anomalyNegativeMarginAlert !== false,
      aiMemoryAutoIndex: aiCfg.aiMemoryAutoIndex !== false,
    };
  } catch {
    return {
      ocrConfidenceThreshold: 0.6,
      ocrAutoCreateDraft: false,
      anomalyWastageThresholdPct: 10,
      anomalyOverdueDaysThreshold: 7,
      anomalyNegativeMarginAlert: true,
      aiMemoryAutoIndex: true,
    };
  }
}

export async function getConfiguredDefaultLocation(tx: Queryable, companyId: number): Promise<string> {
  try {
    const wh = await tx.query<{ name: string; code: string }>(
      `SELECT name, code FROM warehouses
        WHERE company_id = $1 AND is_active = TRUE
        ORDER BY is_default DESC, id ASC
        LIMIT 1`,
      [companyId]
    );
    if (wh.rows[0]?.code) return wh.rows[0].code === 'MAIN' ? 'Main' : wh.rows[0].code;
    return 'Main';
  } catch {
    return 'Main';
  }
}
