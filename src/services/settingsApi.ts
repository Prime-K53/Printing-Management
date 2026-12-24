import { emitAccountingUpdated } from './accountingApi';
import { downloadBlob, requestBlob, requestJson, scopedTenantStorageKey } from './http';
import {
  MasterSettingsBundle,
  MasterSettingsSectionKey,
  parsePaymentTermsDays,
} from '../shared/settingsSchema';
import type { CompanyConfig } from '../pdf/stubs/types';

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

export function syncMasterSettingsToBrowserCaches(
  settings: MasterSettingsBundle,
  companyId?: number | null
): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const termsDays = parsePaymentTermsDays(settings.paymentDetails.defaultPaymentTerms, 30);
    const pdfCfg: CompanyConfig = {
      companyName: settings.organization.name || 'Prime Printing Press',
      addressLine1: settings.organization.address || '',
      city: settings.organization.cityStateZip || '',
      country: '',
      phone: settings.organization.phone || '',
      email: settings.organization.email || '',
      website: settings.organization.website || '',
      companyWebsite: settings.organization.website || '',
      logo: settings.appearance.logoBase64 || '',
      logoBase64: settings.appearance.logoBase64 || '',
      signature: settings.appearance.signatureBase64 || '',
      signatureBase64: settings.appearance.signatureBase64 || '',
      footer: settings.pdfTemplates.defaultFooterText || '',
      receiptFooter: settings.pdfTemplates.defaultFooterText || '',
      currencySymbol: settings.currencies.currencySymbol || 'K',
      invoiceTemplates: {
        engine: settings.pdfTemplates.engine,
        accentColor: settings.pdfTemplates.accentColor || settings.appearance.accentColor || '#146b60',
        companyNameFontSize: settings.pdfTemplates.companyNameFontSize,
        bodyFontSize: settings.pdfTemplates.bodyFontSize,
        fontFamily: settings.pdfTemplates.fontFamily,
        logoWidth: settings.pdfTemplates.logoWidth,
        showCompanyLogo: settings.pdfTemplates.showCompanyLogo,
        showPaymentTerms: settings.pdfTemplates.showPaymentTerms,
        showDueDate: settings.pdfTemplates.showDueDate,
        showOutstandingAndWalletBalances: settings.pdfTemplates.showOutstandingAndWalletBalances,
        showAccountSummary: settings.pdfTemplates.showAccountSummary,
        showConversionHistory: settings.pdfTemplates.showConversionHistory,
      },
      transactionSettings: {
        defaultPaymentTermsDays: termsDays,
        pos: {
          receiptFooter: settings.pdfTemplates.defaultFooterText || '',
        },
      },
    };
    const cfgKey = scopedTenantStorageKey('nexus_company_config', companyId);
    const nameKey = scopedTenantStorageKey('company_config', companyId);
    const masterKey = scopedTenantStorageKey('prime_master_settings', companyId);
    localStorage.setItem(cfgKey, JSON.stringify(pdfCfg));
    localStorage.setItem(nameKey, JSON.stringify({ companyName: pdfCfg.companyName }));
    localStorage.setItem(masterKey, JSON.stringify(settings));
    if (cfgKey !== 'nexus_company_config') {
      localStorage.removeItem('nexus_company_config');
      localStorage.removeItem('company_config');
      localStorage.removeItem('prime_master_settings');
    }
  } catch {
    // ignore storage quota/privacy failures
  }
}

export const settingsApi = {
  async getAll(): Promise<MasterSettingsPayload> {
    const payload = await requestJson<MasterSettingsPayload>('/api/settings');
    syncMasterSettingsToBrowserCaches(payload.settings, payload.companyId);
    return payload;
  },

  async updateSection<K extends MasterSettingsSectionKey>(
    section: K,
    patch: Partial<MasterSettingsBundle[K]>
  ): Promise<{ companyId: number; section: K; settings: MasterSettingsBundle }> {
    const res = await requestJson<{ companyId: number; section: K; settings: MasterSettingsBundle }>(
      `/api/settings/sections/${encodeURIComponent(section)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      }
    );
    syncMasterSettingsToBrowserCaches(res.settings, res.companyId);
    emitAccountingUpdated();
    return res;
  },

  // Payment accounts
  async createPaymentAccount(payload: Omit<PaymentAccountConfigRow, 'id'>) {
    const res = await requestJson<{ paymentAccount: any }>('/api/settings/payment-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async updatePaymentAccount(id: number, payload: Partial<Omit<PaymentAccountConfigRow, 'id'>>) {
    const res = await requestJson<{ paymentAccount: any }>(`/api/settings/payment-accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async deletePaymentAccount(id: number) {
    const res = await requestJson<{ deleted: boolean }>(`/api/settings/payment-accounts/${id}`, {
      method: 'DELETE',
    });
    emitAccountingUpdated();
    return res;
  },

  // Warehouses
  async createWarehouse(payload: Omit<WarehouseRow, 'id'>) {
    const res = await requestJson<{ warehouse: any }>('/api/settings/warehouses', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async updateWarehouse(id: number, payload: Partial<Omit<WarehouseRow, 'id'>>) {
    const res = await requestJson<{ warehouse: any }>(`/api/settings/warehouses/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },

  // Units of measure
  async createUom(payload: Omit<UnitOfMeasureRow, 'id'>) {
    const res = await requestJson<{ uom: any }>('/api/settings/uoms', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async updateUom(id: number, payload: Partial<Omit<UnitOfMeasureRow, 'id'>>) {
    const res = await requestJson<{ uom: any }>(`/api/settings/uoms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async deleteUom(id: number) {
    const res = await requestJson<{ deleted: boolean }>(`/api/settings/uoms/${id}`, {
      method: 'DELETE',
    });
    emitAccountingUpdated();
    return res;
  },

  // Finishing options
  async createFinishingOption(payload: Omit<FinishingOptionRow, 'id'>) {
    const res = await requestJson<{ finishingOption: any }>('/api/settings/finishing-options', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async updateFinishingOption(id: number, payload: Partial<Omit<FinishingOptionRow, 'id'>>) {
    const res = await requestJson<{ finishingOption: any }>(`/api/settings/finishing-options/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },

  // Profit markups
  async createProfitMarkup(payload: Omit<ProfitMarkupRuleRow, 'id'>) {
    const res = await requestJson<{ markupRule: any }>('/api/settings/profit-markups', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async updateProfitMarkup(id: number, payload: Partial<Omit<ProfitMarkupRuleRow, 'id'>>) {
    const res = await requestJson<{ markupRule: any }>(`/api/settings/profit-markups/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async deleteProfitMarkup(id: number) {
    const res = await requestJson<{ deleted: boolean }>(`/api/settings/profit-markups/${id}`, {
      method: 'DELETE',
    });
    emitAccountingUpdated();
    return res;
  },

  // Pricing rules
  async createPricingRule(payload: Omit<PricingRuleRow, 'id'>) {
    const res = await requestJson<{ pricingRule: any }>('/api/settings/pricing-rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async updatePricingRule(id: number, payload: Partial<Omit<PricingRuleRow, 'id'>>) {
    const res = await requestJson<{ pricingRule: any }>(`/api/settings/pricing-rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async deletePricingRule(id: number) {
    const res = await requestJson<{ deleted: boolean }>(`/api/settings/pricing-rules/${id}`, {
      method: 'DELETE',
    });
    emitAccountingUpdated();
    return res;
  },

  // Customer Segments (Settings 17)
  async listCustomerSegments(): Promise<CustomerSegmentRow[]> {
    const res = await requestJson<{ customerSegments: CustomerSegmentRow[] }>('/api/settings/customer-segments');
    return res.customerSegments || [];
  },
  async createCustomerSegment(payload: {
    code?: string;
    name: string;
    description?: string | null;
    defaultDiscountPct?: number;
    defaultTerms?: string;
    sortOrder?: number;
    isActive?: boolean;
  }) {
    const res = await requestJson<{ customerSegment: CustomerSegmentRow }>('/api/settings/customer-segments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res.customerSegment;
  },
  async updateCustomerSegment(
    id: number,
    payload: Partial<{
      name: string;
      description: string | null;
      defaultDiscountPct: number;
      defaultTerms: string;
      sortOrder: number;
      isActive: boolean;
    }>
  ) {
    const res = await requestJson<{ customerSegment: CustomerSegmentRow }>(`/api/settings/customer-segments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res.customerSegment;
  },

  // Price Lists (Settings 17)
  async listPriceLists(): Promise<PriceListRow[]> {
    const res = await requestJson<{ priceLists: PriceListRow[] }>('/api/settings/price-lists');
    return res.priceLists || [];
  },
  async createPriceList(payload: {
    code?: string;
    name: string;
    description?: string | null;
    segmentId?: number | null;
    currencyCode?: string;
    priority?: number;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
    isDefault?: boolean;
    isActive?: boolean;
  }) {
    const res = await requestJson<{ priceList: PriceListRow }>('/api/settings/price-lists', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res.priceList;
  },
  async updatePriceList(
    id: number,
    payload: Partial<{
      name: string;
      description: string | null;
      segmentId: number | null;
      currencyCode: string;
      priority: number;
      effectiveFrom: string | null;
      effectiveTo: string | null;
      isDefault: boolean;
      isActive: boolean;
    }>
  ) {
    const res = await requestJson<{ priceList: PriceListRow }>(`/api/settings/price-lists/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res.priceList;
  },

  /** @deprecated Legacy transport cost rates superseded by transportReserveApi (#18 Transport Reserve Settings). */
  async createTransportRate(payload: Omit<TransportCostRateRow, 'id'>) {
    const res = await requestJson<{ transportRate: any }>('/api/settings/transport-rates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },
  async deleteTransportRate(id: number) {
    const res = await requestJson<{ deleted: boolean }>(`/api/settings/transport-rates/${id}`, {
      method: 'DELETE',
    });
    emitAccountingUpdated();
    return res;
  },

  // Server Backup & Recovery (System Admin 10.34)
  async listBackups(): Promise<string[]> {
    const res = await requestJson<{ backups: string[] }>('/api/backups');
    return Array.isArray(res.backups) ? res.backups : [];
  },
  async createBackup(retention = 10): Promise<{ fileName: string; sizeBytes: number; createdAt: string; sha256?: string }> {
    return requestJson('/api/backup', {
      method: 'POST',
      body: JSON.stringify({ retention }),
    });
  },
  async verifyBackup(fileName: string): Promise<{ ok: boolean; fileName: string; actualSha256: string | null; errors: string[] }> {
    return requestJson(`/api/backups/${encodeURIComponent(fileName)}/verify`, {
      method: 'POST',
    });
  },
  async testRestoreBackup(fileName: string): Promise<{
    ok: boolean;
    isolated: boolean;
    fileName: string;
    format: string;
    schemaMigrationVersion: string | null;
    trialBalanceDiffUnits: string;
    fifoNegativeLotCount: number;
    durationMs: number;
    checks: Record<string, boolean>;
    errors: string[];
  }> {
    return requestJson(`/api/backups/${encodeURIComponent(fileName)}/test-restore`, {
      method: 'POST',
    });
  },
  async downloadBackup(fileName: string): Promise<void> {
    const blob = await requestBlob(`/api/backups/${encodeURIComponent(fileName)}/download`);
    downloadBlob(blob, fileName);
  },
};
