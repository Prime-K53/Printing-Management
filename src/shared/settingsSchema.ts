import type { ItemPictureDisplayMode, PosPictureLayout } from './itemPicture';

/**
 * Authoritative Master Settings & Configuration Centre Taxonomy & Schema.
 *
 * Defines the canonical 10-category, 36-destination settings architecture,
 * typed payloads, safe defaults, and validation boundaries shared between
 * server services, API contracts, and the Master Settings Centre UI.
 */

export type SettingsCategoryId =
  | '01_account_organization'
  | '02_financial_management'
  | '03_sales_customer'
  | '04_inventory_production'
  | '05_pricing_profitability'
  | '06_documents_automation'
  | '07_referral_program'
  | '08_ai_intelligence'
  | '09_governance_security'
  | '10_system_administration';

export type SettingsDestinationId =
  | 'organization_profile'
  | 'appearance'
  | 'general_operations'
  | 'financial_years'
  | 'currencies_exchange_rates'
  | 'chart_of_accounts'
  | 'payment_details'
  | 'sales_pos'
  | 'customers_suppliers'
  | 'discount_pricing_rules'
  | 'transaction_policies'
  | 'inventory'
  | 'locations_warehouses'
  | 'production_manufacturing'
  | 'finishing_options'
  | 'profit_markups'
  | 'pricing_rules'
  | 'transport_cost_allocation'
  | 'pdf_templates'
  | 'documents_numbering'
  | 'notifications'
  | 'integrations'
  | 'referral_configuration'
  | 'rewards_eligibility'
  | 'ai_providers_models'
  | 'ai_budgets_permissions'
  | 'ocr_document_intelligence'
  | 'ai_memory_automation'
  | 'users_permissions'
  | 'approvals_workflows'
  | 'audit_activity_logs'
  | 'security_data_protection'
  | 'privacy_compliance'
  | 'backup_recovery'
  | 'about_licensing'
  | 'system_diagnostics';

export interface SettingsDestinationMeta {
  id: SettingsDestinationId;
  number: number;
  title: string;
  categoryId: SettingsCategoryId;
  summary: string;
  keywords: string[];
  requiredPermission?: string;
}

export interface SettingsCategoryMeta {
  id: SettingsCategoryId;
  code: string;
  title: string;
  description: string;
  destinations: SettingsDestinationMeta[];
}

export const SETTINGS_CATEGORIES: SettingsCategoryMeta[] = [
  {
    id: '01_account_organization',
    code: '01',
    title: 'Account & Organization',
    description: 'Legal identity, regional formatting, visual theme, brand assets, and operational schedule.',
    destinations: [
      {
        id: 'organization_profile',
        number: 1,
        title: 'Organization Profile',
        categoryId: '01_account_organization',
        summary: 'Company name, registration/TPIN, contact details, addresses, timezone, locale, and date format.',
        keywords: ['company', 'legal', 'ein', 'tpin', 'address', 'timezone', 'locale', 'date', 'contact'],
      },
      {
        id: 'appearance',
        number: 2,
        title: 'Appearance',
        categoryId: '01_account_organization',
        summary: 'Workspace theme, brand accent color, company logo, authorised signature, and document branding.',
        keywords: ['theme', 'light', 'dark', 'logo', 'signature', 'brand', 'color', 'density'],
      },
      {
        id: 'general_operations',
        number: 3,
        title: 'General Operations',
        categoryId: '01_account_organization',
        summary: 'Business operating hours, working days, turnaround defaults, job handling, and delivery defaults.',
        keywords: ['hours', 'turnaround', 'delivery', 'job', 'priority', 'walk-in', 'operations'],
      },
    ],
  },
  {
    id: '02_financial_management',
    code: '02',
    title: 'Financial Management',
    description: 'Fiscal calendars, currencies, exchange rates, default ledger mappings, and payment accounts.',
    destinations: [
      {
        id: 'financial_years',
        number: 4,
        title: 'Financial Years',
        categoryId: '02_financial_management',
        summary: 'Fiscal year start month, opening/closing dates, period locking, and close checklist policy.',
        keywords: ['fiscal', 'year', 'period', 'closing', 'lock', 'retained earnings'],
      },
      {
        id: 'currencies_exchange_rates',
        number: 5,
        title: 'Currencies & Exchange Rates',
        categoryId: '02_financial_management',
        summary: 'Base currency, currency symbol, decimal precision, rounding mode, accounting method, and FX rates.',
        keywords: ['currency', 'mwk', 'usd', 'zmw', 'fx', 'exchange rate', 'rounding', 'decimals'],
      },
      {
        id: 'chart_of_accounts',
        number: 6,
        title: 'Chart of Accounts',
        categoryId: '02_financial_management',
        summary: 'Default ledger account mappings, control accounts, deposit accounts, and wallet liability account.',
        keywords: ['coa', 'accounts', 'ledger', 'control', 'wallet', '2310', 'ar', 'ap', 'cogs'],
      },
      {
        id: 'payment_details',
        number: 7,
        title: 'Payment Details',
        categoryId: '02_financial_management',
        summary: 'Bank accounts, mobile money wallets, payment instructions, reference formats, and accepted methods.',
        keywords: ['bank', 'mobile money', 'airtel', 'mpamba', 'instructions', 'payment methods'],
      },
    ],
  },
  {
    id: '03_sales_customer',
    code: '03',
    title: 'Sales & Customer Management',
    description: 'POS counter behaviour, customer/supplier account defaults, discounts, tax, and transaction rules.',
    destinations: [
      {
        id: 'sales_pos',
        number: 8,
        title: 'Sales & POS',
        categoryId: '03_sales_customer',
        summary: 'POS counter defaults, item picture visibility, receipt printing, WhatsApp receipt behaviour, barcode scanning, and shift controls.',
        keywords: ['pos', 'checkout', 'receipt', 'barcode', 'split', 'shift', 'walk-in', 'picture', 'pictures', 'image', 'photo', 'thumbnail'],
      },
      {
        id: 'customers_suppliers',
        number: 9,
        title: 'Customers & Suppliers',
        categoryId: '03_sales_customer',
        summary: 'Credit limits, default payment terms, customer classifications, school parent/department billing, and supplier defaults.',
        keywords: ['customer', 'supplier', 'vendor', 'credit limit', 'terms', 'school', 'department'],
      },
      {
        id: 'discount_pricing_rules',
        number: 10,
        title: 'Taxes & Tax Codes',
        categoryId: '03_sales_customer',
        summary: 'Default sales/VAT rate, tax calculation mode, and jurisdiction tax codes. Discount caps, stacking, and price rules live in Pricing Policies (#17).',
        keywords: ['tax', 'vat', 'tax code', 'jurisdiction', 'exclusive', 'inclusive'],
      },
      {
        id: 'transaction_policies',
        number: 11,
        title: 'Transaction Policies',
        categoryId: '03_sales_customer',
        summary: 'Credit sales eligibility, payment allocation order, cancellations, reversals, and refund approval windows.',
        keywords: ['credit sales', 'allocation', 'refund', 'void', 'reversal', 'cancellation'],
      },
    ],
  },
  {
    id: '04_inventory_production',
    code: '04',
    title: 'Inventory & Production',
    description: 'Stock policies, UOMs, warehouses, production/BOM workflows, wastage tolerances, and finishing catalog.',
    destinations: [
      {
        id: 'inventory',
        number: 12,
        title: 'Inventory',
        categoryId: '04_inventory_production',
        summary: 'Valuation method, stock thresholds, units of measure, negative stock guards, and consumable policies.',
        keywords: ['stock', 'valuation', 'uom', 'unit', 'reorder', 'consumable', 'adjustment', 'picture', 'image', 'photo'],
      },
      {
        id: 'locations_warehouses',
        number: 13,
        title: 'Locations & Warehouses',
        categoryId: '04_inventory_production',
        summary: 'Warehouses, press floors, retail counters, default location, and multi-site readiness.',
        keywords: ['warehouse', 'location', 'main', 'store', 'site', 'transfer'],
      },
      {
        id: 'production_manufacturing',
        number: 14,
        title: 'Production & Manufacturing',
        categoryId: '04_inventory_production',
        summary: 'BOM consumption rules, wastage allowances, QC checkpoints, print desk sheet rates, and job costing.',
        keywords: ['production', 'bom', 'wastage', 'qc', 'exam', 'job costing', 'typing', 'sheet'],
      },
      {
        id: 'finishing_options',
        number: 15,
        title: 'Finishing Options',
        categoryId: '04_inventory_production',
        summary: 'Binding, cutting, laminating, folding, default finishing prices, waste percentages, and QC rules.',
        keywords: ['finishing', 'binding', 'cutting', 'laminating', 'folding', 'stapling', 'spiral'],
      },
    ],
  },
  {
    id: '05_pricing_profitability',
    code: '05',
    title: 'Pricing & Profitability',
    description: 'Cost-plus/margin markups, customer/product pricing rules, margin floors, and transport cost allocation.',
    destinations: [
      {
        id: 'profit_markups',
        number: 16,
        title: 'Profit Markups',
        categoryId: '05_pricing_profitability',
        summary: 'Global, category, product, and service markup rules, calculation method, and line override controls.',
        keywords: ['markup', 'margin', 'cost-plus', 'profit', 'override'],
      },
      {
        id: 'pricing_rules',
        number: 17,
        title: 'Pricing Policies',
        categoryId: '05_pricing_profitability',
        summary: 'Global pricing policies: rule precedence, margin protection, stacking, promo compatibility, approvals, and branch inheritance.',
        keywords: ['pricing', 'policy', 'policies', 'floor', 'minimum price', 'margin protection', 'precedence', 'stacking', 'approval', 'below cost'],
      },
      {
        id: 'transport_cost_allocation',
        number: 18,
        title: 'Transport Reserve Settings',
        categoryId: '05_pricing_profitability',
        summary: 'Transport reserve percentage, expense categories, and rate-change history applied to new sales invoices.',
        keywords: ['transport', 'reserve', 'reserve percentage', 'fleet', 'fuel', 'categories', 'rate history'],
      },
    ],
  },
  {
    id: '06_documents_automation',
    code: '06',
    title: 'Documents & Automation',
    description: 'PDF layouts, sequential document numbering, notification triggers/channels, and external integrations.',
    destinations: [
      {
        id: 'pdf_templates',
        number: 19,
        title: 'PDF Templates',
        categoryId: '06_documents_automation',
        summary: 'Quotation, invoice, receipt, delivery note, credit note, and PO PDF styling, fonts, and visible blocks.',
        keywords: ['pdf', 'template', 'font', 'accent', 'footer', 'logo', 'wallet balance'],
      },
      {
        id: 'documents_numbering',
        number: 20,
        title: 'Documents & Numbering Policies',
        categoryId: '06_documents_automation',
        summary: 'Document prefixes, sequential zero-padding, quote validity, QR authenticity, and document terminology.',
        keywords: ['prefix', 'inv', 'numbering', 'sequence', 'qr', 'validity', 'terminology'],
      },
      {
        id: 'notifications',
        number: 21,
        title: 'Notifications',
        categoryId: '06_documents_automation',
        summary: 'Email, SMS, and WhatsApp event triggers, sender identities, templates, and quiet-hours policies.',
        keywords: ['email', 'sms', 'whatsapp', 'notification', 'alert', 'trigger', 'quiet hours'],
      },
      {
        id: 'integrations',
        number: 22,
        title: 'Integrations',
        categoryId: '06_documents_automation',
        summary: 'Bank feeds (SimpleFIN/OFX), Twilio messaging, SMTP relay, webhooks, and external connectors.',
        keywords: ['integration', 'twilio', 'smtp', 'bank feed', 'webhook', 'api'],
      },
    ],
  },
  {
    id: '07_referral_program',
    code: '07',
    title: 'Referral Program',
    description: 'Advocate rewards, new-customer discounts, spend-only wallet rules, eligibility, and fraud controls.',
    destinations: [
      {
        id: 'referral_configuration',
        number: 23,
        title: 'Referral Configuration',
        categoryId: '07_referral_program',
        summary: 'Program policy (5% new-customer discount, 5% referrer wallet reward, spend-only non-withdrawable wallet).',
        keywords: ['referral', '5%', 'wallet', 'spend-only', 'discount', 'reward'],
      },
      {
        id: 'rewards_eligibility',
        number: 24,
        title: 'Rewards & Eligibility',
        categoryId: '07_referral_program',
        summary: 'Minimum qualifying spend, per-order caps, attribution windows, item eligibility, and approval gates.',
        keywords: ['eligibility', 'campaign', 'cap', 'attribution', 'fraud', 'approval'],
      },
    ],
  },
  {
    id: '08_ai_intelligence',
    code: '08',
    title: 'AI & Intelligence',
    description: 'AI providers, model routing, budgets, maker-checker enforcement, OCR thresholds, and memory controls.',
    destinations: [
      {
        id: 'ai_providers_models',
        number: 25,
        title: 'AI Providers & Models',
        categoryId: '08_ai_intelligence',
        summary: 'Provider selection, model aliases, API credential status (server-side), and grounding preferences.',
        keywords: ['ai', 'gemini', 'openai', 'model', 'provider', 'grounding'],
      },
      {
        id: 'ai_budgets_permissions',
        number: 26,
        title: 'AI Budgets & Permissions',
        categoryId: '08_ai_intelligence',
        summary: 'Monthly token/spend limits, maker-checker action controls, and role authorization boundaries.',
        keywords: ['budget', 'tokens', 'maker-checker', 'permissions', 'approval'],
      },
      {
        id: 'ocr_document_intelligence',
        number: 27,
        title: 'OCR & Document Intelligence',
        categoryId: '08_ai_intelligence',
        summary: 'OCR confidence threshold, manual review gating, auto-draft policy, and scan retention days.',
        keywords: ['ocr', 'confidence', 'scanner', 'receipt', 'bill', 'threshold'],
      },
      {
        id: 'ai_memory_automation',
        number: 28,
        title: 'AI Memory & Automation',
        categoryId: '08_ai_intelligence',
        summary: 'Context-only memory indexing, wastage & anomaly alert thresholds, and retention purge controls.',
        keywords: ['memory', 'reindex', 'anomaly', 'wastage', 'retention', 'purge'],
      },
    ],
  },
  {
    id: '09_governance_security',
    code: '09',
    title: 'Governance & Security',
    description: 'Users, RBAC permissions, approval workflows, immutable audit logs, 2FA/session policies, and privacy.',
    destinations: [
      {
        id: 'users_permissions',
        number: 29,
        title: 'Users & Permissions',
        categoryId: '09_governance_security',
        summary: 'User accounts, invitations, company memberships, and role-based access control matrix.',
        keywords: ['users', 'roles', 'rbac', 'permissions', 'members', 'invite'],
      },
      {
        id: 'approvals_workflows',
        number: 30,
        title: 'Approvals & Workflows',
        categoryId: '09_governance_security',
        summary: 'Financial approval thresholds, dual-control sign-off rules, and workflow delegation.',
        keywords: ['approval', 'workflow', 'threshold', 'dual control', 'policy'],
      },
      {
        id: 'audit_activity_logs',
        number: 31,
        title: 'Audit & Activity Logs',
        categoryId: '09_governance_security',
        summary: 'Tamper-evident hash-chained ledger audit trail, AI audit logs, and compliance inspection.',
        keywords: ['audit', 'activity', 'hash chain', 'logs', 'compliance'],
      },
      {
        id: 'security_data_protection',
        number: 32,
        title: 'Security & Data Protection',
        categoryId: '09_governance_security',
        summary: 'Two-factor authentication (2FA), password complexity, session timeouts, and multi-tenant RLS guardrails.',
        keywords: ['2fa', 'password', 'session', 'timeout', 'security', 'rls'],
      },
      {
        id: 'privacy_compliance',
        number: 33,
        title: 'Privacy & Compliance',
        categoryId: '09_governance_security',
        summary: 'Customer communication consents, suppression lists, data retention periods, and statutory privacy policy.',
        keywords: ['privacy', 'consent', 'opt-out', 'retention', 'gdpr', 'compliance'],
      },
    ],
  },
  {
    id: '10_system_administration',
    code: '10',
    title: 'System Administration',
    description: 'Server backups, restore readiness, licensing/releases, and live database/queue diagnostics.',
    destinations: [
      {
        id: 'backup_recovery',
        number: 34,
        title: 'Backup & Recovery',
        categoryId: '10_system_administration',
        summary: 'Server SQL backup snapshots, automated backup retention, restore readiness, and browser cache tools.',
        keywords: ['backup', 'restore', 'snapshot', 'recovery', 'export'],
      },
      {
        id: 'about_licensing',
        number: 35,
        title: 'About & Licensing',
        categoryId: '10_system_administration',
        summary: 'Application version, release history, active subscription plan, and company workspace metadata.',
        keywords: ['about', 'version', 'license', 'subscription', 'releases'],
      },
      {
        id: 'system_diagnostics',
        number: 36,
        title: 'System Diagnostics',
        categoryId: '10_system_administration',
        summary: 'Database health, migration status, audit summary, queue metrics, and configuration integrity checks.',
        keywords: ['diagnostics', 'health', 'migrations', 'database', 'metrics'],
      },
    ],
  },
];

export type CompanyThemeValue = 'light' | 'dark' | 'classic' | 'slate' | 'midnight';

export interface OrganizationProfileSettings {
  name: string;
  legalName: string;
  registrationNumber: string;
  ein: string;
  tagline: string;
  phone: string;
  email: string;
  website: string;
  address: string;
  postalAddress: string;
  cityStateZip: string;
  timezone: string;
  locale: string;
  dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD MMM YYYY';
}

export interface AppearanceSettings {
  theme: CompanyThemeValue;
  accentColor: string;
  logoBase64: string;
  signatureBase64: string;
  compactDensity: boolean;
  showDocumentWatermark: boolean;
  brandHeaderStyle: 'classic' | 'modern' | 'minimal';
}

export interface GeneralOperationsSettings {
  businessHoursWeekday: string;
  businessHoursSaturday: string;
  closedOnSundays: boolean;
  defaultJobPriority: 'low' | 'normal' | 'high' | 'urgent';
  defaultTurnaroundHours: number;
  autoAssignJobs: boolean;
  defaultDeliveryMethod: 'pickup' | 'local_delivery' | 'courier';
  requireCustomerPoForCreditJobs: boolean;
  allowWalkInQuickJobs: boolean;
}

export interface FinancialYearsSettings {
  fiscalYearStartMonth: number;
  closingDate: string;
  enforcePeriodChecklist: boolean;
  autoLockClosedPeriods: boolean;
  yearEndRetainedEarningsAccountCode: string;
}

export interface CurrenciesSettings {
  baseCurrency: string;
  currencySymbol: string;
  decimalPlaces: 2 | 3 | 4;
  roundingMode: 'HALF_EVEN' | 'HALF_UP';
  accountingMethod: 'accrual' | 'cash';
  allowMultiCurrency: boolean;
  autoApplyLatestFxRate: boolean;
}

export interface ChartOfAccountsSettings {
  defaultDepositAccountId: string;
  defaultArAccountCode: string;
  defaultApAccountCode: string;
  defaultSalesAccountCode: string;
  defaultCogsAccountCode: string;
  defaultInventoryAccountCode: string;
  defaultTaxPayableAccountCode: string;
  walletLiabilityAccountCode: string;
}

export interface PaymentDetailsSettings {
  defaultPaymentTerms: string;
  acceptedMethods: {
    cash: boolean;
    mobile_money: boolean;
    card: boolean;
    bank_transfer: boolean;
    wallet: boolean;
    on_account: boolean;
  };
  defaultPaymentInstructions: string;
  paymentReferenceFormat: string;
}

export interface SalesPosSettings {
  defaultWalkInName: string;
  defaultReceiptCopies: number;
  autoPrintReceipt: boolean;
  defaultSendWhatsAppReceipt: boolean;
  allowDiscountOverrideInPos: boolean;
  allowPriceOverrideInPos: boolean;
  requireShiftOpenForPos: boolean;
  barcodeScanAutoAdd: boolean;
  allowSplitPayments: boolean;
  itemPictureDisplayMode: ItemPictureDisplayMode;
  posPictureLayout: PosPictureLayout;
  showMissingPicturePlaceholder: boolean;
  autoOptimizeItemPictures: boolean;
  showPicturesInPosVariantPicker: boolean;
  posItemsPerRow: number;
}

export interface CustomersSuppliersSettings {
  defaultCustomerCreditLimit: number;
  defaultCustomerTerms: string;
  defaultSupplierTerms: string;
  defaultCustomerClassification: 'individual' | 'school' | 'corporate' | 'wholesale' | 'government' | 'reseller' | 'retail' | 'ngo';
  enforceCreditLimitOnInvoices: boolean;
  allowSchoolDepartmentSplitBilling: boolean;
  autoCreateCustomerWallet: boolean;
  requireSupplierTaxId: boolean;
  sigDefaultAnnualInterestPct: number;
}

export const PAYMENT_TERMS_OPTIONS = [
  'Due on Receipt',
  'Net 7',
  'Net 15',
  'Net 30',
  'Net 45',
  'Net 60',
] as const;

export interface DiscountTaxRulesSettings {
  salesTaxRate: number;
  defaultTaxCode: string;
  taxCalculationMode: 'exclusive' | 'inclusive';
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  allowLineDiscounts: boolean;
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  maxCashierDiscountPercent: number;
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  maxManagerDiscountPercent: number;
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  stackPromotionsWithReferral: boolean;
}

export interface TransactionPoliciesSettings {
  allowCreditSales: boolean;
  paymentAllocationOrder: 'oldest_first' | 'manual' | 'largest_first';
  allowInvoiceCancellationBeforePayment: boolean;
  requireApprovalForRefunds: boolean;
  refundWindowDays: number;
  voidWindowDays: number;
  requireReasonOnReversal: boolean;
}

export interface InventorySettings {
  valuationMethod: 'weighted_average' | 'fifo';
  allowNegativeStock: boolean;
  defaultLowStockThreshold: number;
  defaultReorderPoint: number;
  enforceStockCountApproval: boolean;
  autoClassifyConsumables: boolean;
  defaultConsumptionPosting: 'immediate_issue' | 'on_completion';
}

export interface LocationsSettings {
  defaultWarehouseCode: string;
  requireLocationOnTransfers: boolean;
  allowCrossLocationFulfillment: boolean;
  multiSiteEnabled: boolean;
}

export interface ContractAssessmentTypeSetting {
  id: string;
  name: string;
  pagesPerLearner: number;
  amountPerLearner: number;
}

export interface ProductionSettings {
  defaultWastageAllowancePct: number;
  requireBomCheckBeforeStart: boolean;
  requireQcBeforeCompletion: boolean;
  qcSampleRatePct: number;
  defaultExamTeacherCopies: number;
  autoConsumeMaterialOnCompletion: boolean;
  jobCostingMethod: 'actual' | 'standard';
  extraTypingFinishingPerPage: number;
  manualSellingPricePerSheet: number;
  assessmentTypes: ContractAssessmentTypeSetting[];
}

export interface FinishingSettings {
  requireFinishingApprovalForCustom: boolean;
  defaultFinishingTurnaroundHours: number;
}

export interface ProfitMarkupsSettings {
  defaultGlobalMarkupPct: number;
  defaultCalculationMethod: 'cost_plus' | 'gross_margin';
  allowLineItemMarkupOverride: boolean;
  warnBelowTargetMargin: boolean;
}

export type PricingPrecedenceMode =
  | 'deterministic_7_tier'
  | 'customer_specific'
  | 'tier_volume'
  | 'product_rule'
  | 'markup_default'
  | 'lowest_price';

export type DiscountStackingPolicy =
  | 'highest_precedence'
  | 'best_for_customer'
  | 'stack_compatible'
  | 'no_stacking';

export type PromotionCompatibilityPolicy =
  | 'exclusive'
  | 'stack_with_segment'
  | 'stack_with_volume'
  | 'stack_all_capped';

export type QuantityDiscountPolicy =
  | 'apply_best_tier'
  | 'apply_matching_bracket'
  | 'disabled';

export type AdjustmentApplicationOrder = 'before_discount' | 'after_discount';

export interface PricingRulesSettings {
  pricingPoliciesActive: boolean;
  enforceMinimumSellingPrice: boolean;
  defaultMinimumMarginPct: number;
  pricingPrecedence: PricingPrecedenceMode;
  blockBelowCostSales: boolean;
  allowBelowCostWithApproval: boolean;
  discountStackingPolicy: DiscountStackingPolicy;
  adjustmentApplicationOrder: AdjustmentApplicationOrder;
  maxStackedDiscountPct: number;
  allowManualDiscounts: boolean;
  maxManualDiscountPct: number;
  allowManualPriceOverrides: boolean;
  promotionCompatibility: PromotionCompatibilityPolicy;
  quantityDiscountPolicy: QuantityDiscountPolicy;
  approvalThresholdDiscountPct: number;
  approvalThresholdPriceReductionPct: number;
  approvalThresholdBelowMarginPct: number;
  requireMakerCheckerForApprovals: boolean;
  exceptionalPricingRoles: string[];
  defaultPricingBehavior: 'standard_price' | 'cost_plus_markup' | 'require_price_list';
  branchPolicyInheritance: 'inherit_head_office' | 'allow_branch_override';
  policyEffectiveFrom: string | null;
}

export interface TransportSettings {
  enableTransportAllocation: boolean;
  defaultAllocationMethod: 'flat_per_job' | 'per_km' | 'per_kg' | 'percent_of_subtotal' | 'zone';
  allocateTransportToJobCost: boolean;
  defaultDeliveryFee: number;
}

export interface PdfTemplatesSettings {
  engine: 'Standard' | 'Advanced' | 'Custom' | 'Classic' | 'Modern' | 'Professional' | 'Clean';
  accentColor: string;
  fontFamily: 'Helvetica' | 'Courier' | 'Times-Roman' | 'Comic Sans MS';
  companyNameFontSize: number;
  bodyFontSize: number;
  logoWidth: number;
  showCompanyLogo: boolean;
  showSignature: boolean;
  showPaymentTerms: boolean;
  showDueDate: boolean;
  showOutstandingAndWalletBalances: boolean;
  showAccountSummary: boolean;
  showConversionHistory: boolean;
  defaultFooterText: string;
  enabledDocuments: {
    quotation: boolean;
    invoice: boolean;
    receipt: boolean;
    deliveryNote: boolean;
    creditNote: boolean;
    purchaseOrder: boolean;
  };
}

export interface DocumentNumberingSettings {
  unifiedDesign: string;
  invoicePrefix: string;
  salesReceiptPrefix: string;
  quotePrefix: string;
  creditNotePrefix: string;
  receiptPrefix: string;
  deliveryNotePrefix: string;
  purchaseOrderPrefix: string;
  billPrefix: string;
  jobPrefix: string;
  posPrefix: string;
  zeroPadding: number;
  resetYearly: boolean;
  quoteValidityDays: number;
  enableQrVerification: boolean;
  documentTerminology: {
    quoteLabel: string;
    invoiceLabel: string;
    receiptLabel: string;
    deliveryNoteLabel: string;
  };
}

export function normalizeUnifiedDesign(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9/-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

export function formatUnifiedDocumentNumber(
  identityPrefix: string,
  unifiedDesign: string | null | undefined,
  sequence: number | string,
  zeroPadding = 4
): string {
  const cleanPrefix = String(identityPrefix || 'DOC')
    .trim()
    .toUpperCase()
    .replace(/-+$/g, '') || 'DOC';
  const cleanDesign = normalizeUnifiedDesign(unifiedDesign);
  const width = Math.min(8, Math.max(3, Number(zeroPadding) || 4));
  const seqStr =
    typeof sequence === 'number'
      ? String(Math.max(0, Math.trunc(sequence))).padStart(width, '0')
      : String(sequence).trim();
  return cleanDesign ? `${cleanPrefix}-${cleanDesign}-${seqStr}` : `${cleanPrefix}-${seqStr}`;
}

export interface NotificationsSettings {
  enableEmailNotifications: boolean;
  enableSmsNotifications: boolean;
  enableWhatsAppNotifications: boolean;
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
  whatsappBusinessNumber: string;
  quietHoursStart: string;
  quietHoursEnd: string;
  eventTriggers: {
    invoice_issued: boolean;
    payment_received: boolean;
    invoice_overdue: boolean;
    quote_sent: boolean;
    job_ready: boolean;
    approval_required: boolean;
    low_stock_alert: boolean;
    daily_digest: boolean;
  };
}

export interface IntegrationsSettings {
  smsProvider: 'twilio' | 'disabled';
  smtpHost: string;
  smtpPort: number;
  smtpFrom: string;
  bankFeedProvider: 'manual' | 'simplefin' | 'ofx';
  webhookUrl: string;
  apiAccessEnabled: boolean;
}

export interface ReferralProgramSettings {
  enabled: boolean;
  refereeDiscountPercent: number;
  referrerRewardPercent: number;
  /** Non-negotiable business rule: wallet balance is spend-only. */
  walletSpendOnly: true;
  /** Non-negotiable business rule: wallet balance is non-withdrawable. */
  walletNonWithdrawable: true;
  minQualifyingSpend: number;
  maxReferrerRewardPerOrder: number | null;
  maxRefereeDiscountPerOrder: number | null;
  attributionWindowDays: number;
  rewardApprovalThreshold: number | null;
  requireFirstOrderOnly: boolean;
  preventSelfReferral: boolean;
  rewardTrigger: 'on_paid' | 'on_invoiced';
  eligibleItemTypes: string[];
}

export interface AiIntelligenceSettings {
  ocrConfidenceThreshold: number;
  ocrAutoCreateDraft: boolean;
  ocrRetentionDays: number;
  anomalyWastageThresholdPct: number;
  anomalyNegativeMarginAlert: boolean;
  anomalyOverdueDaysThreshold: number;
  aiMemoryAutoIndex: boolean;
  aiMemoryContextOnly: boolean;
  aiMakerCheckerEnforced: boolean;
  aiAbstainWhenUngrounded: boolean;
}

export interface SecurityPolicySettings {
  require2faForAdmins: boolean;
  minPasswordLength: number;
  requirePasswordComplexity: boolean;
  sessionTimeoutMinutes: number;
  maxFailedLoginAttempts: number;
  auditHashVerificationEnabled: boolean;
}

export interface PrivacyComplianceSettings {
  financialRetentionYears: number;
  auditRetentionYears: number;
  communicationLogRetentionDays: number;
  enforceMarketingOptInConsent: boolean;
  privacyNoticeText: string;
  dataControllerEmail: string;
  complianceSpecVersion?: string;
  ownerSignOffAt?: string;
  ownerSignOffBy?: string;
  payrollBankClearingFormat?: 'csv' | 'txt';
}

export interface SystemAdminSettings {
  autoBackupEnabled: boolean;
  backupFrequencyHours: number;
  backupRetentionCount: number;
  includeAttachmentsInBackup: boolean;
}

export interface MasterSettingsBundle {
  organization: OrganizationProfileSettings;
  appearance: AppearanceSettings;
  operations: GeneralOperationsSettings;
  financialYears: FinancialYearsSettings;
  currencies: CurrenciesSettings;
  chartOfAccounts: ChartOfAccountsSettings;
  paymentDetails: PaymentDetailsSettings;
  salesPos: SalesPosSettings;
  customersSuppliers: CustomersSuppliersSettings;
  discountsTax: DiscountTaxRulesSettings;
  transactionPolicies: TransactionPoliciesSettings;
  inventory: InventorySettings;
  locations: LocationsSettings;
  production: ProductionSettings;
  finishing: FinishingSettings;
  profitMarkups: ProfitMarkupsSettings;
  pricingRules: PricingRulesSettings;
  transport: TransportSettings;
  pdfTemplates: PdfTemplatesSettings;
  documentNumbering: DocumentNumberingSettings;
  notifications: NotificationsSettings;
  integrations: IntegrationsSettings;
  referral: ReferralProgramSettings;
  ai: AiIntelligenceSettings;
  security: SecurityPolicySettings;
  privacy: PrivacyComplianceSettings;
  systemAdmin: SystemAdminSettings;
}

export type MasterSettingsSectionKey = keyof MasterSettingsBundle;

export const DEFAULT_MASTER_SETTINGS: Omit<MasterSettingsBundle, 'organization' | 'appearance' | 'financialYears' | 'currencies'> & {
  organization: Omit<OrganizationProfileSettings, 'name' | 'legalName' | 'ein' | 'address' | 'cityStateZip' | 'phone' | 'email' | 'website'>;
  appearance: Omit<AppearanceSettings, 'theme' | 'accentColor' | 'logoBase64' | 'signatureBase64'>;
  financialYears: Omit<FinancialYearsSettings, 'fiscalYearStartMonth' | 'closingDate' | 'enforcePeriodChecklist'>;
  currencies: Omit<CurrenciesSettings, 'baseCurrency' | 'currencySymbol' | 'decimalPlaces' | 'roundingMode' | 'accountingMethod'>;
} = {
  organization: {
    registrationNumber: '',
    tagline: '',
    postalAddress: '',
    timezone: 'Africa/Blantyre',
    locale: 'en-MW',
    dateFormat: 'YYYY-MM-DD',
  },
  appearance: {
    compactDensity: false,
    showDocumentWatermark: false,
    brandHeaderStyle: 'classic',
  },
  operations: {
    businessHoursWeekday: '08:00 - 17:00',
    businessHoursSaturday: '08:30 - 13:00',
    closedOnSundays: true,
    defaultJobPriority: 'normal',
    defaultTurnaroundHours: 24,
    autoAssignJobs: false,
    defaultDeliveryMethod: 'pickup',
    requireCustomerPoForCreditJobs: false,
    allowWalkInQuickJobs: true,
  },
  financialYears: {
    autoLockClosedPeriods: true,
    yearEndRetainedEarningsAccountCode: '3200',
  },
  currencies: {
    allowMultiCurrency: true,
    autoApplyLatestFxRate: true,
  },
  chartOfAccounts: {
    defaultDepositAccountId: '',
    defaultArAccountCode: '1100',
    defaultApAccountCode: '2000',
    defaultSalesAccountCode: '4000',
    defaultCogsAccountCode: '5000',
    defaultInventoryAccountCode: '1200',
    defaultTaxPayableAccountCode: '2200',
    walletLiabilityAccountCode: '2310',
  },
  paymentDetails: {
    defaultPaymentTerms: 'Due on Receipt',
    acceptedMethods: {
      cash: true,
      mobile_money: true,
      card: true,
      bank_transfer: true,
      wallet: true,
      on_account: true,
    },
    defaultPaymentInstructions: 'Quote invoice or job reference when making bank or mobile money transfers.',
    paymentReferenceFormat: '{DOC_PREFIX}-{DOC_NUMBER}',
  },
  salesPos: {
    defaultWalkInName: 'Walk-In Cash Customer',
    defaultReceiptCopies: 1,
    autoPrintReceipt: false,
    defaultSendWhatsAppReceipt: true,
    allowDiscountOverrideInPos: true,
    allowPriceOverrideInPos: false,
    requireShiftOpenForPos: false,
    barcodeScanAutoAdd: true,
    allowSplitPayments: true,
    itemPictureDisplayMode: 'pos_and_inventory',
    posPictureLayout: 'thumbnail',
    showMissingPicturePlaceholder: false,
    autoOptimizeItemPictures: true,
    showPicturesInPosVariantPicker: true,
    posItemsPerRow: 3,
  },
  customersSuppliers: {
    defaultCustomerCreditLimit: 0,
    defaultCustomerTerms: 'Due on Receipt',
    defaultSupplierTerms: 'Net 30',
    defaultCustomerClassification: 'individual',
    enforceCreditLimitOnInvoices: true,
    allowSchoolDepartmentSplitBilling: true,
    autoCreateCustomerWallet: true,
    requireSupplierTaxId: false,
    sigDefaultAnnualInterestPct: 20,
  },
  discountsTax: {
    salesTaxRate: 0,
    defaultTaxCode: '',
    taxCalculationMode: 'exclusive',
    allowLineDiscounts: true,
    maxCashierDiscountPercent: 5,
    maxManagerDiscountPercent: 25,
    stackPromotionsWithReferral: false,
  },
  transactionPolicies: {
    allowCreditSales: true,
    paymentAllocationOrder: 'oldest_first',
    allowInvoiceCancellationBeforePayment: true,
    requireApprovalForRefunds: true,
    refundWindowDays: 30,
    voidWindowDays: 14,
    requireReasonOnReversal: true,
  },
  inventory: {
    valuationMethod: 'fifo',
    allowNegativeStock: false,
    defaultLowStockThreshold: 10,
    defaultReorderPoint: 20,
    enforceStockCountApproval: true,
    autoClassifyConsumables: true,
    defaultConsumptionPosting: 'immediate_issue',
  },
  locations: {
    defaultWarehouseCode: 'MAIN',
    requireLocationOnTransfers: true,
    allowCrossLocationFulfillment: true,
    multiSiteEnabled: false,
  },
  production: {
    defaultWastageAllowancePct: 10,
    requireBomCheckBeforeStart: false,
    requireQcBeforeCompletion: true,
    qcSampleRatePct: 10,
    defaultExamTeacherCopies: 2,
    autoConsumeMaterialOnCompletion: true,
    jobCostingMethod: 'actual',
    extraTypingFinishingPerPage: 0,
    manualSellingPricePerSheet: 0,
    assessmentTypes: [
      { id: 'assess_4p', name: 'Four pages', pagesPerLearner: 4, amountPerLearner: 1000 },
      { id: 'assess_6p', name: 'Six pages', pagesPerLearner: 6, amountPerLearner: 1500 },
      { id: 'assess_8p', name: 'Eight pages', pagesPerLearner: 8, amountPerLearner: 2000 },
      { id: 'assess_10p', name: '10 pages', pagesPerLearner: 10, amountPerLearner: 2500 },
      { id: 'assess_12p_plus', name: '12 or more pages per learner', pagesPerLearner: 12, amountPerLearner: 3000 },
    ],
  },
  finishing: {
    requireFinishingApprovalForCustom: false,
    defaultFinishingTurnaroundHours: 8,
  },
  profitMarkups: {
    defaultGlobalMarkupPct: 30,
    defaultCalculationMethod: 'cost_plus',
    allowLineItemMarkupOverride: true,
    warnBelowTargetMargin: true,
  },
  pricingRules: {
    pricingPoliciesActive: true,
    enforceMinimumSellingPrice: true,
    defaultMinimumMarginPct: 12,
    pricingPrecedence: 'deterministic_7_tier',
    blockBelowCostSales: false,
    allowBelowCostWithApproval: true,
    discountStackingPolicy: 'highest_precedence',
    adjustmentApplicationOrder: 'before_discount',
    maxStackedDiscountPct: 35,
    allowManualDiscounts: true,
    maxManualDiscountPct: 25,
    allowManualPriceOverrides: true,
    promotionCompatibility: 'exclusive',
    quantityDiscountPolicy: 'apply_best_tier',
    approvalThresholdDiscountPct: 15,
    approvalThresholdPriceReductionPct: 15,
    approvalThresholdBelowMarginPct: 15,
    requireMakerCheckerForApprovals: true,
    exceptionalPricingRoles: ['Administrator', 'Accountant'],
    defaultPricingBehavior: 'standard_price',
    branchPolicyInheritance: 'inherit_head_office',
    policyEffectiveFrom: null,
  },
  transport: {
    enableTransportAllocation: true,
    defaultAllocationMethod: 'flat_per_job',
    allocateTransportToJobCost: true,
    defaultDeliveryFee: 0,
  },
  pdfTemplates: {
    engine: 'Classic',
    accentColor: '#146b60',
    fontFamily: 'Helvetica',
    companyNameFontSize: 18,
    bodyFontSize: 12,
    logoWidth: 140,
    showCompanyLogo: true,
    showSignature: true,
    showPaymentTerms: true,
    showDueDate: true,
    showOutstandingAndWalletBalances: false,
    showAccountSummary: false,
    showConversionHistory: true,
    defaultFooterText: '',
    enabledDocuments: {
      quotation: true,
      invoice: true,
      receipt: true,
      deliveryNote: true,
      creditNote: true,
      purchaseOrder: true,
    },
  },
  documentNumbering: {
    unifiedDesign: '',
    invoicePrefix: 'INV',
    salesReceiptPrefix: 'SR',
    quotePrefix: 'EST',
    creditNotePrefix: 'CM',
    receiptPrefix: 'RCP',
    deliveryNotePrefix: 'DN',
    purchaseOrderPrefix: 'PO',
    billPrefix: 'BILL',
    jobPrefix: 'JOB',
    posPrefix: 'POS',
    zeroPadding: 4,
    resetYearly: true,
    quoteValidityDays: 30,
    enableQrVerification: true,
    documentTerminology: {
      quoteLabel: 'Quotation',
      invoiceLabel: 'Invoice',
      receiptLabel: 'Receipt',
      deliveryNoteLabel: 'Delivery Note',
    },
  },
  notifications: {
    enableEmailNotifications: true,
    enableSmsNotifications: false,
    enableWhatsAppNotifications: true,
    senderName: '',
    senderEmail: '',
    replyToEmail: '',
    whatsappBusinessNumber: '',
    quietHoursStart: '21:00',
    quietHoursEnd: '07:00',
    eventTriggers: {
      invoice_issued: true,
      payment_received: true,
      invoice_overdue: true,
      quote_sent: true,
      job_ready: true,
      approval_required: true,
      low_stock_alert: true,
      daily_digest: false,
    },
  },
  integrations: {
    smsProvider: 'twilio',
    smtpHost: '',
    smtpPort: 587,
    smtpFrom: '',
    bankFeedProvider: 'manual',
    webhookUrl: '',
    apiAccessEnabled: true,
  },
  referral: {
    enabled: true,
    refereeDiscountPercent: 5,
    referrerRewardPercent: 5,
    walletSpendOnly: true,
    walletNonWithdrawable: true,
    minQualifyingSpend: 100,
    maxReferrerRewardPerOrder: 100,
    maxRefereeDiscountPerOrder: 100,
    attributionWindowDays: 90,
    rewardApprovalThreshold: 250,
    requireFirstOrderOnly: true,
    preventSelfReferral: true,
    rewardTrigger: 'on_paid',
    eligibleItemTypes: ['stationery', 'printing_service', 'printed_product'],
  },
  ai: {
    ocrConfidenceThreshold: 0.6,
    ocrAutoCreateDraft: false,
    ocrRetentionDays: 90,
    anomalyWastageThresholdPct: 10,
    anomalyNegativeMarginAlert: true,
    anomalyOverdueDaysThreshold: 7,
    aiMemoryAutoIndex: true,
    aiMemoryContextOnly: true,
    aiMakerCheckerEnforced: true,
    aiAbstainWhenUngrounded: true,
  },
  security: {
    require2faForAdmins: false,
    minPasswordLength: 10,
    requirePasswordComplexity: true,
    sessionTimeoutMinutes: 480,
    maxFailedLoginAttempts: 5,
    auditHashVerificationEnabled: true,
  },
  privacy: {
    financialRetentionYears: 7,
    auditRetentionYears: 7,
    communicationLogRetentionDays: 365,
    enforceMarketingOptInConsent: true,
    privacyNoticeText: 'Customer contact and transaction data are processed solely for order fulfillment, statutory accounting, and consented updates.',
    dataControllerEmail: '',
    complianceSpecVersion: '2026.1-mw-baseline',
    ownerSignOffAt: '',
    ownerSignOffBy: '',
    payrollBankClearingFormat: 'csv',
  },
  systemAdmin: {
    autoBackupEnabled: true,
    backupFrequencyHours: 24,
    backupRetentionCount: 14,
    includeAttachmentsInBackup: true,
  },
};

export function parsePaymentTermsDays(termsLabel: string | null | undefined, fallbackDays = 30): number {
  const s = String(termsLabel || '').trim().toLowerCase();
  if (!s) return fallbackDays;
  if (s.includes('receipt') || s === 'cod' || s === 'cash') return 0;
  const match = s.match(/(\d{1,3})/);
  if (match) {
    const days = Number(match[1]);
    if (Number.isFinite(days) && days >= 0 && days <= 365) return days;
  }
  return fallbackDays;
}
