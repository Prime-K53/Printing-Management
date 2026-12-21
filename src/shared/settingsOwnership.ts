import type {
  MasterSettingsSectionKey,
  SettingsDestinationId,
} from './settingsSchema';

export type SettingScope = 'Company-wide' | 'Site / Warehouse' | 'User / Session';
export type SettingSensitivity =
  | 'Ordinary'
  | 'Operational'
  | 'Financial-critical'
  | 'Security-sensitive';
export type SettingWiringStatus = 'wired' | 'centrally_managed' | 'not_wired';

export interface SettingsOwnershipMeta {
  destinationId: SettingsDestinationId;
  sectionKey: MasterSettingsSectionKey | 'domain_table';
  authoritativeOwner: string;
  canonicalReader: string;
  canonicalWriter: string;
  scope: SettingScope;
  sensitivity: SettingSensitivity;
  wiringStatus: SettingWiringStatus;
  consumers: string[];
  gapNote?: string;
}

export const SETTINGS_OWNERSHIP_REGISTRY: Record<
  SettingsDestinationId,
  SettingsOwnershipMeta
> = {
  organization_profile: {
    destinationId: 'organization_profile',
    sectionKey: 'organization',
    authoritativeOwner: 'PostgreSQL table: companies',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle) & GET /api/companies/current',
    canonicalWriter: 'PUT /api/settings/sections/organization',
    scope: 'Company-wide',
    sensitivity: 'Ordinary',
    wiringStatus: 'wired',
    consumers: [
      'Application header & tenant switcher',
      'PDF Invoices, Quotes, Receipts & Delivery Notes (templateSettings)',
      'QR verification metadata & customer statements',
    ],
  },
  appearance: {
    destinationId: 'appearance',
    sectionKey: 'appearance',
    authoritativeOwner: 'PostgreSQL tables: companies (theme, accent_color) + company_settings (branding.*)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle)',
    canonicalWriter: 'PUT /api/settings/sections/appearance',
    scope: 'Company-wide',
    sensitivity: 'Ordinary',
    wiringStatus: 'wired',
    consumers: [
      'Global workspace theme & UserProfileMenu theme selector',
      'PDF logo & authorised signature rendering (templateSettings)',
    ],
  },
  general_operations: {
    destinationId: 'general_operations',
    sectionKey: 'operations',
    authoritativeOwner: 'PostgreSQL table: company_settings (master_settings.operations)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle)',
    canonicalWriter: 'PUT /api/settings/sections/operations',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'centrally_managed',
    consumers: ['Master Settings Operations store'],
    gapNote:
      'Persisted and audited centrally; Quick Print and Production Schedule do not yet auto-fill turnaround hours or hard-block credit jobs lacking a customer PO.',
  },
  financial_years: {
    destinationId: 'financial_years',
    sectionKey: 'financialYears',
    authoritativeOwner:
      'PostgreSQL tables: companies (fiscal_year_start_month), company_settings (closing_date, period_close.enforce_checklist), accounting_periods',
    canonicalReader: 'GET /api/settings + GET /api/finance-controls/periods',
    canonicalWriter: 'PUT /api/settings/sections/financialYears + period-close lifecycle endpoints',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'accountingEngine.ts (enforces company_settings.closing_date on all postings)',
      'periodCloseService.ts (enforces period_close.enforce_checklist & period lock)',
      'FinanceControlsView Period Close tab',
    ],
  },
  currencies_exchange_rates: {
    destinationId: 'currencies_exchange_rates',
    sectionKey: 'currencies',
    authoritativeOwner:
      'PostgreSQL tables: companies (base_currency, decimal_places, rounding_mode, accounting_method) + exchange_rates',
    canonicalReader: 'GET /api/settings + /api/currencies/rates',
    canonicalWriter: 'PUT /api/settings/sections/currencies + /api/currencies/rates',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'accountingEngine.ts (BigInt SCALE4 rounding & immutable base currency lock)',
      'salesService.ts & fxRevaluationService.ts',
      'UI currency formatter',
    ],
  },
  chart_of_accounts: {
    destinationId: 'chart_of_accounts',
    sectionKey: 'chartOfAccounts',
    authoritativeOwner:
      'PostgreSQL tables: accounts + company_settings (company.default_bank_account_id, wallet_liability_account_code, master_settings.chartOfAccounts)',
    canonicalReader: 'GET /api/settings + /api/accounts',
    canonicalWriter: 'PUT /api/settings/sections/chartOfAccounts',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'customerWalletService.ts (wallet_liability_account_code GL 2310)',
      'salesService.ts & posService.ts default deposit/control accounts',
    ],
  },
  payment_details: {
    destinationId: 'payment_details',
    sectionKey: 'paymentDetails',
    authoritativeOwner:
      'PostgreSQL tables: payment_accounts_config + company_settings (company.default_payment_terms, master_settings.paymentDetails)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle + listDomainTables)',
    canonicalWriter: 'PUT /api/settings/sections/paymentDetails + /api/settings/payment-accounts',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'posService.ts (acceptedMethods enforcement at checkout)',
      'salesService.ts (getConfiguredPaymentTermsDays for invoice due dates)',
      'PDF invoice payment instructions',
    ],
  },
  sales_pos: {
    destinationId: 'sales_pos',
    sectionKey: 'salesPos',
    authoritativeOwner: 'PostgreSQL table: company_settings (master_settings.salesPos)',
    canonicalReader: 'GET /api/settings + GET /api/pos/bootstrap',
    canonicalWriter: 'PUT /api/settings/sections/salesPos',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: [
      'posService.ts (allowSplitPayments guard & defaultWalkInName resolution)',
      'POS Counter UI defaults (barcode scanner, receipt prompt)',
    ],
  },
  customers_suppliers: {
    destinationId: 'customers_suppliers',
    sectionKey: 'customersSuppliers',
    authoritativeOwner: 'PostgreSQL table: company_settings (master_settings.customersSuppliers)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle)',
    canonicalWriter: 'PUT /api/settings/sections/customersSuppliers',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: [
      'customerAgreementService.ts (sigDefaultAnnualInterestPct updates template v2 interest rate)',
      'Master Settings Customers & Suppliers defaults store',
    ],
    gapNote:
      'SIG annual interest rate is live-wired to customer agreements; default credit limit, classification, and payment terms are stored centrally and are not yet auto-filled in customer/vendor onboarding forms.',
  },
  discount_pricing_rules: {
    destinationId: 'discount_pricing_rules',
    sectionKey: 'discountsTax',
    authoritativeOwner:
      'PostgreSQL tables: companies (sales_tax_rate) + tax_codes + company_settings (documents.default_tax_code, master_settings.discountsTax)',
    canonicalReader: 'GET /api/settings + /api/tax/codes',
    canonicalWriter: 'PUT /api/settings/sections/discountsTax + /api/tax/codes',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'taxService.ts & TaxCodesView',
      'NewInvoiceModal / salesService.ts default salesTaxRate',
    ],
    gapNote:
      'Default sales tax rate & tax codes are live-wired. Discount caps, stacking, and price overrides are governed separately under #17 Pricing Policies (pricingRules).',
  },
  transaction_policies: {
    destinationId: 'transaction_policies',
    sectionKey: 'transactionPolicies',
    authoritativeOwner: 'PostgreSQL table: company_settings (master_settings.transactionPolicies)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle)',
    canonicalWriter: 'PUT /api/settings/sections/transactionPolicies',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'posService.ts (blocks on_account checkout when allowCreditSales is false)',
      'salesExchangeService.ts (enforces 14-day defective-product exchange window separately)',
    ],
    gapNote:
      'Credit sales toggle is enforced at POS checkout; max refund/void window days & payment allocation order are persisted centrally pending automated invoice matching hooks.',
  },
  inventory: {
    destinationId: 'inventory',
    sectionKey: 'inventory',
    authoritativeOwner:
      'PostgreSQL tables: units_of_measure + company_settings (master_settings.inventory)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle + listDomainTables)',
    canonicalWriter: 'PUT /api/settings/sections/inventory + /api/settings/uoms',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'centrally_managed',
    consumers: ['Inventory UOM catalog (units_of_measure)', 'Inventory Operations view'],
    gapNote:
      'UOM catalog is editable and soft-deactivatable in DB (referenced UOMs cannot be deleted). Stock valuation is authoritative Perpetual FIFO in fifoLotService.ts and operationalReports.ts.',
  },
  locations_warehouses: {
    destinationId: 'locations_warehouses',
    sectionKey: 'locations',
    authoritativeOwner:
      'PostgreSQL tables: warehouses + company_settings (master_settings.locations)',
    canonicalReader: 'GET /api/settings (getConfiguredDefaultLocation + listDomainTables)',
    canonicalWriter: 'PUT /api/settings/sections/locations + /api/settings/warehouses',
    scope: 'Site / Warehouse',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: [
      'inventoryOpsService.ts (getConfiguredDefaultLocation on stock counts, transfers, POS, and adjustments)',
    ],
  },
  production_manufacturing: {
    destinationId: 'production_manufacturing',
    sectionKey: 'production',
    authoritativeOwner:
      'PostgreSQL table: company_settings (printing.extra_typing_finishing_per_page, printing.manual_selling_price_per_sheet, master_settings.production)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle) & GET /api/companies/current',
    canonicalWriter: 'PUT /api/settings/sections/production',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: [
      'printingRecordsService.ts (defaultExamTeacherCopies when generating exam papers)',
      'aiService.ts (getConfiguredWastageThresholdPct for press waste anomaly alerts)',
      'QuickPrintView pricing defaults via /api/companies/current',
    ],
  },
  finishing_options: {
    destinationId: 'finishing_options',
    sectionKey: 'finishing',
    authoritativeOwner:
      'PostgreSQL tables: finishing_options + company_settings (master_settings.finishing)',
    canonicalReader: 'GET /api/settings (listDomainTables)',
    canonicalWriter: 'PUT /api/settings/sections/finishing + /api/settings/finishing-options',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'centrally_managed',
    consumers: ['Finishing Services catalog table (finishing_options)'],
    gapNote:
      'Authoritative finishing catalog persisted and editable centrally; Quick Print and Commercial Quotes do not yet auto-price line items from finishing_options rows.',
  },
  profit_markups: {
    destinationId: 'profit_markups',
    sectionKey: 'profitMarkups',
    authoritativeOwner:
      'PostgreSQL tables: profit_markup_rules + company_settings (master_settings.profitMarkups)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle + listDomainTables)',
    canonicalWriter: 'PUT /api/settings/sections/profitMarkups + /api/settings/profit-markups',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'pricingEngineService.ts (reads global markupCfg defaults)',
      'biForecastingService.ts (defaultGlobalMarkupPct target baseline)',
      'Profit Markup Rules registry (profit_markup_rules)',
    ],
    gapNote:
      'Global markup defaults feed pricingEngineService & BI forecasting; granular profit_markup_rules rows are stored centrally and are not yet auto-applied by Quote/Quick Print line calculators.',
  },
  pricing_rules: {
    destinationId: 'pricing_rules',
    sectionKey: 'pricingRules',
    authoritativeOwner:
      'PostgreSQL tables: pricing_rules + company_settings (master_settings.pricingRules)',
    canonicalReader: 'GET /api/settings (readMasterSettingsBundle + listDomainTables)',
    canonicalWriter: 'PUT /api/settings/sections/pricingRules + /api/settings/pricing-rules',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'pricingEngineService.ts (7-tier precedence, stacking, promo compatibility, margin floor)',
      'advancedPricingService.ts & pricingRoutes.ts (approval thresholds & floor enforcement)',
      'biForecastingService.ts (defaultMinimumMarginPct)',
    ],
  },
  transport_cost_allocation: {
    destinationId: 'transport_cost_allocation',
    sectionKey: 'domain_table',
    authoritativeOwner:
      'PostgreSQL tables: transport_reserve_settings, transport_reserve_rate_history, transport_expense_categories',
    canonicalReader: 'GET /api/transport-reserve/settings + GET /api/transport-reserve/categories',
    canonicalWriter: 'PUT /api/transport-reserve/settings + POST/PATCH /api/transport-reserve/categories',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'transportReserveService.ts (automatic reserve percentage applied to new sales invoices)',
      'Transport Reserve expense tracking & shortfall alerts',
    ],
  },
  pdf_templates: {
    destinationId: 'pdf_templates',
    sectionKey: 'pdfTemplates',
    authoritativeOwner:
      'PostgreSQL table: company_settings (documents.footer_text, master_settings.pdfTemplates)',
    canonicalReader: 'GET /api/settings -> syncMasterSettingsToBrowserCaches -> templateSettings.ts',
    canonicalWriter: 'PUT /api/settings/sections/pdfTemplates',
    scope: 'Company-wide',
    sensitivity: 'Ordinary',
    wiringStatus: 'wired',
    consumers: [
      'src/pdf/templateSettings.ts',
      'Commercial Invoice, Quotation, Receipt & Delivery Note PDF renderers',
    ],
  },
  documents_numbering: {
    destinationId: 'documents_numbering',
    sectionKey: 'documentNumbering',
    authoritativeOwner:
      'PostgreSQL table: company_settings (documents.invoice_number_prefix, master_settings.documentNumbering)',
    canonicalReader: 'GET /api/settings + commercialHelpers.resolveDocNumberPolicy + getConfiguredDocPrefix',
    canonicalWriter: 'PUT /api/settings/sections/documentNumbering',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: [
      'commercialHelpers.ts (generateNextDocNumber prefixes & zero-padding)',
      'salesService.ts (quoteValidityDays default expiry)',
      'PDF document titles & QR verification toggle',
    ],
  },
  notifications: {
    destinationId: 'notifications',
    sectionKey: 'notifications',
    authoritativeOwner:
      'PostgreSQL tables: communication_templates + company_settings (master_settings.notifications)',
    canonicalReader: 'GET /api/settings + GET /api/communications/templates',
    canonicalWriter: 'PUT /api/settings/sections/notifications + POST /api/communications/templates',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'centrally_managed',
    consumers: [
      'communicationsService.ts (SMS/WhatsApp/Email templates)',
      'whatsappDeliveryService.ts (reads whatsappBusinessNumber)',
      'Communications Inbox & Dispatch log',
    ],
    gapNote:
      'Message templates and WhatsApp sender number are live; quiet hours & automated event-trigger queuing are persisted centrally pending background scheduler dispatch.',
  },
  integrations: {
    destinationId: 'integrations',
    sectionKey: 'integrations',
    authoritativeOwner:
      'PostgreSQL tables: integrations (AES-256-GCM encrypted secret) + company_settings (master_settings.integrations)',
    canonicalReader: 'GET /api/settings + GET /api/admin/integrations',
    canonicalWriter:
      'PUT /api/settings/sections/integrations + POST /api/admin/integrations + POST /api/admin/integrations/:id/rotate-secret',
    scope: 'Company-wide',
    sensitivity: 'Security-sensitive',
    wiringStatus: 'wired',
    consumers: [
      'adminService.ts / IntegrationManager (encrypted secret rotation)',
      'twilioService.ts & bankingService.ts (env credentials status)',
    ],
    gapNote:
      'Integration registry & write-only secret rotation are live; outbound webhookUrl & SMTP host overrides are stored centrally while transport reads server env SMTP/Twilio.',
  },
  referral_configuration: {
    destinationId: 'referral_configuration',
    sectionKey: 'referral',
    authoritativeOwner:
      'PostgreSQL tables: company_settings (master_settings.referral) + referral_programs + referral_campaigns',
    canonicalReader: 'GET /api/settings + /api/smart-ops/referrals',
    canonicalWriter: 'PUT /api/settings/sections/referral',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'referralConfigService.ts & referralAttributionService.ts',
      'POS & Commercial checkout (locked 5% discount, 5% reward, spend-only non-withdrawable wallet GL 2310)',
    ],
  },
  rewards_eligibility: {
    destinationId: 'rewards_eligibility',
    sectionKey: 'referral',
    authoritativeOwner:
      'PostgreSQL tables: company_settings (master_settings.referral) + referral_campaigns',
    canonicalReader: 'GET /api/settings + /api/smart-ops/referrals',
    canonicalWriter: 'PUT /api/settings/sections/referral + campaign configuration endpoints',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'referralQualificationService.ts & referralRewardService.ts',
      'Smart Operations Referrals dashboard',
    ],
  },
  ai_providers_models: {
    destinationId: 'ai_providers_models',
    sectionKey: 'domain_table',
    authoritativeOwner: 'PostgreSQL table: ai_config (api_key_encrypted AES-256-GCM, fallback_api_key_encrypted)',
    canonicalReader: 'GET /api/ai/config (returns hasApiKey boolean only; secrets NEVER returned)',
    canonicalWriter: 'POST /api/ai/config',
    scope: 'Company-wide',
    sensitivity: 'Security-sensitive',
    wiringStatus: 'wired',
    consumers: [
      'aiRoutes.ts (/api/ai/chat, /api/ai/memory/reindex, /api/ai/invoice/propose)',
      'aiProvider.ts (primary + fallback provider routing)',
    ],
  },
  ai_budgets_permissions: {
    destinationId: 'ai_budgets_permissions',
    sectionKey: 'ai',
    authoritativeOwner: 'PostgreSQL tables: ai_budgets + company_settings (master_settings.ai guardrails)',
    canonicalReader: 'GET /api/ai/budget + GET /api/settings',
    canonicalWriter: 'PUT /api/ai/budget + PUT /api/settings/sections/ai',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'aiService.ts (reserveAttempt / settleAttempt fail-closed token & spend caps)',
      'aiService.ts (enforced Maker-Checker proposed actions)',
      'aiClaimVerifier.ts (abstain when ungrounded)',
    ],
  },
  ocr_document_intelligence: {
    destinationId: 'ocr_document_intelligence',
    sectionKey: 'ai',
    authoritativeOwner: 'PostgreSQL table: company_settings (master_settings.ai)',
    canonicalReader: 'GET /api/settings (getConfiguredOcrThreshold)',
    canonicalWriter: 'PUT /api/settings/sections/ai',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: [
      'ocrService.ts (getConfiguredOcrThreshold flags needs_review on low-confidence supplier bill scans)',
    ],
  },
  ai_memory_automation: {
    destinationId: 'ai_memory_automation',
    sectionKey: 'ai',
    authoritativeOwner: 'PostgreSQL tables: company_settings (master_settings.ai) + ai_memory_chunks',
    canonicalReader: 'GET /api/settings (getConfiguredWastageThresholdPct)',
    canonicalWriter: 'PUT /api/settings/sections/ai + POST /api/ai/memory/reindex + POST /api/ai/retention/purge',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: [
      'aiService.ts (getConfiguredWastageThresholdPct in detectAnomalies)',
      'aiMemoryService.ts (context-only semantic recall chunks)',
    ],
  },
  users_permissions: {
    destinationId: 'users_permissions',
    sectionKey: 'domain_table',
    authoritativeOwner: 'PostgreSQL tables: users, company_memberships, user_invitations + permissions.ts',
    canonicalReader: 'GET /api/users + GET /api/permissions/matrix',
    canonicalWriter: '/api/users/* (role updates, invites, revocations)',
    scope: 'Company-wide',
    sensitivity: 'Security-sensitive',
    wiringStatus: 'wired',
    consumers: [
      'authMiddleware.ts (RBAC permission enforcement on every API endpoint)',
      'AccessControlView',
    ],
  },
  approvals_workflows: {
    destinationId: 'approvals_workflows',
    sectionKey: 'domain_table',
    authoritativeOwner: 'PostgreSQL tables: approval_policies + approval_requests',
    canonicalReader: 'GET /api/finance-controls/approval-policies + /api/finance-controls/approvals',
    canonicalWriter: 'PUT /api/finance-controls/approval-policies',
    scope: 'Company-wide',
    sensitivity: 'Financial-critical',
    wiringStatus: 'wired',
    consumers: [
      'approvalService.ts (Maker-Checker gating on bills, vendor payments, JEs, expenses)',
      'FinanceControlsView Approvals queue',
    ],
  },
  audit_activity_logs: {
    destinationId: 'audit_activity_logs',
    sectionKey: 'domain_table',
    authoritativeOwner: 'PostgreSQL tables: audit_log (SHA-256 chain) + ai_audit_logs',
    canonicalReader: 'GET /api/audit/logs + GET /api/ai/audit + GET /api/admin/audit/summary',
    canonicalWriter: 'Server audit.ts (append-only immutable writer)',
    scope: 'Company-wide',
    sensitivity: 'Security-sensitive',
    wiringStatus: 'wired',
    consumers: [
      'All state-mutating server routes & Settings Centre mutations',
      'AiAgentView Configuration audit trail',
    ],
  },
  security_data_protection: {
    destinationId: 'security_data_protection',
    sectionKey: 'security',
    authoritativeOwner:
      'PostgreSQL tables: user_two_factor + company_settings (master_settings.security)',
    canonicalReader: 'GET /api/settings + /api/auth/2fa/status',
    canonicalWriter: 'PUT /api/settings/sections/security + /api/auth/2fa/*',
    scope: 'Company-wide',
    sensitivity: 'Security-sensitive',
    wiringStatus: 'centrally_managed',
    consumers: ['TwoFactorSetup (per-user TOTP enrollment & backup codes)'],
    gapNote:
      '2FA enrollment is live per user; company-wide minPasswordLength, sessionTimeoutMinutes & maxFailedLoginAttempts are stored centrally while authRoutes.ts currently uses server defaults.',
  },
  privacy_compliance: {
    destinationId: 'privacy_compliance',
    sectionKey: 'privacy',
    authoritativeOwner:
      'PostgreSQL tables: communication_consents + communication_suppressions + company_settings (master_settings.privacy)',
    canonicalReader: 'GET /api/settings + /api/communications/consents',
    canonicalWriter: 'PUT /api/settings/sections/privacy + /api/communications/consents',
    scope: 'Company-wide',
    sensitivity: 'Security-sensitive',
    wiringStatus: 'centrally_managed',
    consumers: [
      'ConsentManagement & communicationsService.ts consent/suppression checks',
      'complianceValidation.ts (payrollBankClearingFormat export format)',
    ],
    gapNote:
      'Consent/suppression enforcement and payroll bank clearing format are live; automated age-based purge cron for retention years is not scheduled automatically.',
  },
  backup_recovery: {
    destinationId: 'backup_recovery',
    sectionKey: 'systemAdmin',
    authoritativeOwner:
      'Server filesystem backups (backupService.ts) + company_settings (master_settings.systemAdmin)',
    canonicalReader: 'GET /api/settings + GET /api/admin/backup/status + GET /api/admin/restore/readiness',
    canonicalWriter: 'PUT /api/settings/sections/systemAdmin + POST /api/backup/create',
    scope: 'Company-wide',
    sensitivity: 'Security-sensitive',
    wiringStatus: 'centrally_managed',
    consumers: [
      'adminRoutes.ts backup status & operator restore readiness',
      'Non-authoritative browser JSON snapshot tools (explicitly separated from PostgreSQL)',
    ],
    gapNote:
      'Manual snapshot creation & readiness verification are live; scheduled cron backup frequency is stored centrally pending a background worker.',
  },
  about_licensing: {
    destinationId: 'about_licensing',
    sectionKey: 'domain_table',
    authoritativeOwner: 'PostgreSQL tables: releases + subscriptions + package.json metadata',
    canonicalReader: 'GET /api/settings + GET /api/admin/releases + GET /api/admin/subscriptions',
    canonicalWriter: 'Read-only system metadata / release feed',
    scope: 'Company-wide',
    sensitivity: 'Ordinary',
    wiringStatus: 'wired',
    consumers: ['Master Settings About & Licensing', 'ReleaseManager'],
  },
  system_diagnostics: {
    destinationId: 'system_diagnostics',
    sectionKey: 'domain_table',
    authoritativeOwner: 'PostgreSQL health, RLS policies, domain tables & server environment flags',
    canonicalReader: 'GET /api/settings + GET /api/admin/health',
    canonicalWriter: 'Read-only diagnostic probe',
    scope: 'Company-wide',
    sensitivity: 'Operational',
    wiringStatus: 'wired',
    consumers: ['HealthDashboard', 'Master Settings Configuration Integrity Check'],
  },
};

export function getOwnershipMeta(destId: SettingsDestinationId): SettingsOwnershipMeta {
  return SETTINGS_OWNERSHIP_REGISTRY[destId];
}
