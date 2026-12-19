export type DestStatus = 'wired' | 'central' | 'none';
export type ConfigOwner =
  | 'companies'
  | 'company_profiles'
  | 'company_settings'
  | 'financial_years'
  | 'currencies'
  | 'exchange_rates'
  | 'accounts'
  | 'customers'
  | 'vendors'
  | 'items'
  | 'printing'
  | 'transport_reserve'
  | 'ai_config'
  | 'referral_config'
  | 'integrations'
  | 'approvals'
  | 'audit_log'
  | 'users'
  | 'env'
  | 'computed'
  | 'none';

export interface SettingsDestination {
  label: string;
  desc: string;
  status: DestStatus;
  owner: ConfigOwner;
  readers: string[];
  permission: string;
}

export interface SettingsCategory {
  id: string;
  label: string;
  items: SettingsDestination[];
}

/** Ownership registry — metadata only. Not a configuration store. */
export const SETTINGS_REGISTRY: SettingsCategory[] = [
  { id: 'account', label: '01 · Account & Organization', items: [
    { label: 'Organization Profile', desc: 'Company name, contacts, addresses, regional settings', status: 'wired', owner: 'company_profiles', readers: ['companyApi.getProfile', 'SettingsView'], permission: 'companies:settings:read' },
    { label: 'Appearance', desc: 'Theme, brand colors, logo and interface preferences', status: 'wired', owner: 'company_profiles', readers: ['SettingsView'], permission: 'companies:settings:read' },
    { label: 'General Operations', desc: 'Operating hours, job handling and delivery defaults', status: 'none', owner: 'company_settings', readers: [], permission: 'companies:settings:read' },
  ]},
  { id: 'financial', label: '02 · Financial Management', items: [
    { label: 'Financial Years', desc: 'Year definitions, active year and period locking', status: 'wired', owner: 'financial_years', readers: ['accountingEngine'], permission: 'companies:settings:read' },
    { label: 'Currencies & Exchange Rates', desc: 'Currencies, base currency, precision and rates', status: 'central', owner: 'exchange_rates', readers: ['commercialHelpers', 'fxService'], permission: 'companies:settings:read' },
    { label: 'Chart of Accounts', desc: 'Ledger accounts, mappings and control accounts', status: 'wired', owner: 'accounts', readers: ['ChartOfAccountsView', 'accountingEngine'], permission: 'accounts:read' },
    { label: 'Payment Details', desc: 'Bank and mobile money accounts and references', status: 'wired', owner: 'accounts', readers: ['paymentsService'], permission: 'companies:settings:read' },
  ]},
  { id: 'sales', label: '03 · Sales & Customer Management', items: [
    { label: 'Sales & POS', desc: 'Checkout, receipts and retail selling preferences', status: 'wired', owner: 'computed', readers: ['posService'], permission: 'pos:read' },
    { label: 'Customers & Suppliers', desc: 'Account defaults, credit limits, terms and departments', status: 'wired', owner: 'customers', readers: ['CustomersView', 'salesService'], permission: 'customers:read' },
    { label: 'Taxes & Tax Codes', desc: 'Default sales/VAT rate, tax mode, and jurisdiction tax codes', status: 'wired', owner: 'company_settings', readers: ['salesService', 'posService', 'TaxCodesView'], permission: 'companies:settings:read' },
    { label: 'Transaction Policies', desc: 'Credit, allocation, cancellation and refund policies', status: 'none', owner: 'none', readers: [], permission: 'companies:settings:read' },
  ]},
  { id: 'inventory', label: '04 · Inventory & Production', items: [
    { label: 'Inventory', desc: 'Stock preferences, valuation, thresholds and UoM', status: 'wired', owner: 'items', readers: ['inventoryOpsService'], permission: 'inventory:read' },
    { label: 'Locations & Warehouses', desc: 'Warehouse and storage location configuration', status: 'none', owner: 'none', readers: [], permission: 'companies:settings:read' },
    { label: 'Production & Manufacturing', desc: 'Workflow, BOM, wastage, QC and job costing', status: 'wired', owner: 'printing', readers: ['printingRecordsService'], permission: 'printing:read' },
    { label: 'Finishing Options', desc: 'Binding, cutting, laminating, folding and prices', status: 'none', owner: 'none', readers: [], permission: 'companies:settings:read' },
  ]},
  { id: 'pricing', label: '05 · Pricing & Profitability', items: [
    { label: 'Profit Markups', desc: 'Global, category and line-item markups', status: 'none', owner: 'none', readers: [], permission: 'companies:settings:read' },
    { label: 'Pricing Policies', desc: 'Global discount caps, stacking, precedence, margin protection, and approvals', status: 'wired', owner: 'company_settings', readers: ['pricingEngineService', 'posService', 'salesService', 'quoteService'], permission: 'companies:settings:read' },
    { label: 'Transport Reserve Settings', desc: 'Sales reserve percentage, rate history and expense categories', status: 'wired', owner: 'transport_reserve', readers: ['transportReserveService'], permission: 'transport_reserve:read' },
  ]},
  { id: 'documents', label: '06 · Documents & Automation', items: [
    { label: 'PDF Templates', desc: 'Quotation, invoice, receipt and delivery templates', status: 'wired', owner: 'computed', readers: ['pdfRenderer'], permission: 'documents:read' },
    { label: 'Documents & Numbering Policies', desc: 'Numbering, prefixes, validity and lifecycle', status: 'wired', owner: 'computed', readers: ['numberingService'], permission: 'documents:read' },
    { label: 'Notifications', desc: 'Email, reminders, stock and delivery alerts', status: 'central', owner: 'company_settings', readers: ['communicationsService'], permission: 'companies:settings:read' },
    { label: 'Integrations', desc: 'External services, APIs, webhooks and credentials', status: 'wired', owner: 'integrations', readers: ['adminService'], permission: 'admin:read' },
  ]},
  { id: 'referral', label: '07 · Referral Program', items: [
    { label: 'Referral Configuration', desc: 'Activation, attribution and eligibility rules', status: 'central', owner: 'referral_config', readers: ['referralConfigService'], permission: 'companies:settings:read' },
    { label: 'Rewards & Eligibility', desc: '5% new-customer, 5% referrer (spend-only)', status: 'central', owner: 'referral_config', readers: ['smartOpsService'], permission: 'companies:settings:read' },
  ]},
  { id: 'ai', label: '08 · AI & Intelligence', items: [
    { label: 'AI Providers & Models', desc: 'Provider, model, credentials and availability', status: 'wired', owner: 'ai_config', readers: ['aiService', 'ocrService'], permission: 'ai:read' },
    { label: 'AI Budgets & Permissions', desc: 'Usage budgets, token limits and request controls', status: 'none', owner: 'none', readers: [], permission: 'ai:read' },
    { label: 'OCR & Document Intelligence', desc: 'Receipt/bill OCR, confidence and duplicates', status: 'wired', owner: 'ai_config', readers: ['ocrService'], permission: 'ai:read' },
    { label: 'AI Memory & Automation', desc: 'Semantic memory, retrieval and automation', status: 'central', owner: 'computed', readers: ['aiMemoryService'], permission: 'ai:read' },
  ]},
  { id: 'governance', label: '09 · Governance & Security', items: [
    { label: 'Users & Permissions', desc: 'Roles, permission groups and module access', status: 'wired', owner: 'users', readers: ['permissions', 'authMiddleware'], permission: 'users:read' },
    { label: 'Approvals & Workflows', desc: 'Thresholds, maker-checker and escalation', status: 'wired', owner: 'approvals', readers: ['approvalService'], permission: 'approvals:read' },
    { label: 'Audit & Activity Logs', desc: 'Config, user, financial and security history', status: 'wired', owner: 'audit_log', readers: ['auditService'], permission: 'audit:read' },
    { label: 'Security & Data Protection', desc: 'Auth, sessions, credentials and encryption', status: 'central', owner: 'env', readers: ['authMiddleware'], permission: 'users:read' },
    { label: 'Privacy & Compliance', desc: 'Retention, access, export and privacy', status: 'central', owner: 'computed', readers: ['dpaService'], permission: 'companies:settings:read' },
  ]},
  { id: 'system', label: '10 · System Administration', items: [
    { label: 'Backup & Recovery', desc: 'Backup policies, status and recovery', status: 'central', owner: 'env', readers: ['backupService'], permission: 'admin:read' },
    { label: 'About & Licensing', desc: 'Version, licensing and subscription info', status: 'none', owner: 'none', readers: [], permission: 'companies:settings:read' },
    { label: 'System Diagnostics', desc: 'Health, DB connectivity, sync and performance', status: 'wired', owner: 'computed', readers: ['adminService'], permission: 'admin:read' },
  ]},
];

export const SETTINGS_FLAT: SettingsDestination[] = SETTINGS_REGISTRY.flatMap(c => c.items);

export function searchSettings(query: string): SettingsDestination[] {
  const q = query.trim().toLowerCase();
  if (!q) return SETTINGS_FLAT;
  return SETTINGS_FLAT.filter(d => `${d.label} ${d.desc} ${d.owner}`.toLowerCase().includes(q));
}

/** Detect duplicate readers across destinations (ownership risk). */
export function duplicateReaders(): Array<{ reader: string; destinations: string[] }> {
  const map = new Map<string, string[]>();
  for (const d of SETTINGS_FLAT) for (const r of d.readers) map.set(r, [...(map.get(r) || []), d.label]);
  return [...map.entries()].filter(([, v]) => v.length > 1).map(([reader, destinations]) => ({ reader, destinations }));
}