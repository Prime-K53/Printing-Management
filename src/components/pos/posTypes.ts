import type { ApiPosCatalog } from '../../services/smartOpsApi';
import type { QuickPrintJobDraft } from '../modals/QuickPrintJobModal';
import { classifyFinancialAccountCategory } from '../common/FinancialAccountSelector';

export type PosNavSection = 'sales' | 'inventory' | 'reports' | 'customers' | 'settings' | 'orders';

export type TenderMode = 'cash' | 'mobile_money' | 'card' | 'bank_transfer' | 'split' | 'on_account';
export type TenderMethodLabel = 'Cash' | 'Mobile Money' | 'Card' | 'Bank Transfer';

export interface CartLine {
  key: string;
  itemId?: number;
  variantId?: number;
  description: string;
  sku: string;
  imageUrl?: string | null;
  itemType?: string;
  quantity: number;
  unitPrice: number;
  unitCost?: number | null;
  isTaxable: boolean;
  manualOverride?: boolean;
  quickPrint?: QuickPrintJobDraft;
}

export interface SplitTenderRow {
  key: string;
  tenderMethod: TenderMethodLabel;
  depositAccountId: string;
  amount: string;
  referenceNumber: string;
}

export interface PosPreviewTotals {
  grossSubtotal: number;
  promoId: number | null;
  promoCode: string | null;
  promoDiscount: number;
  referralDiscount: number;
  totalDiscount: number;
  netSubtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  warnings: string[];
  referralInfo: { referrerName: string; code: string } | null;
}

export function deriveTenderMethodFromAccount(
  accounts: ApiPosCatalog['depositAccounts'] | undefined,
  accountId: string
): TenderMethodLabel {
  const found = accounts?.find(a => String(a.id) === accountId);
  if (!found) return 'Cash';
  const cat = classifyFinancialAccountCategory({
    code: found.code,
    name: found.name,
    accountType: (found as { accountType?: string }).accountType,
    detailType: found.detailType,
    bankKind: found.bankKind,
    accountCategory: (found as { accountCategory?: string | null }).accountCategory,
  });
  if (cat === 'mobile_money') return 'Mobile Money';
  if (cat === 'clearing') return 'Card';
  if (cat === 'bank') return 'Bank Transfer';
  return 'Cash';
}

export function buildSmartCashAddSteps(total: number): number[] {
  if (total >= 1000) return [500, 1000, 2000];
  if (total >= 200) return [100, 200, 500];
  if (total >= 50) return [20, 50, 100];
  return [10, 20, 50];
}

export function formatPosDateLabel(now: Date): string {
  return now.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatPosTimeLabel(now: Date): string {
  return now.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function categoryLabelForType(itemType?: string): string {
  switch (itemType) {
    case 'printing_service':
      return 'Printing Services';
    case 'printed_product':
      return 'Printed Products';
    case 'stationery':
      return 'Stationery';
    case 'raw_material':
      return 'Materials';
    default:
      return 'Custom Jobs';
  }
}

export function csvEscape(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
