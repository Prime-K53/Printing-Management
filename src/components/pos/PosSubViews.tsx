import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  Layers,
  MessageCircle,
  Package,
  Pause,
  Plus,
  Printer,
  RotateCcw,
  ScanLine,
  Search,
  Settings,
  Tag,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import type { ApiPosCatalog } from '../../services/smartOpsApi';
import { formatCurrency } from '../../utils/currency';
import { ItemThumbnail } from '../inventory/ItemPictureField';
import { BarcodeScanner } from './BarcodeScanner';
import { ShiftManager } from './ShiftManager';
import { SuspendedSalesView } from './SuspendedSalesView';
import { RefundPanel } from './RefundPanel';
import { categoryLabelForType } from './posTypes';

type CatalogItem = ApiPosCatalog['items'][number];
type CatalogCustomer = ApiPosCatalog['customers'][number];
type RecentOrder = ApiPosCatalog['recentOrders'][number];

interface PosInventoryViewProps {
  items: CatalogItem[];
  currency: string;
  showPictures: boolean;
  onAddToCart: (item: CatalogItem) => void;
  dateLabel: string;
  timeLabel: string;
}

export const PosInventoryView: React.FC<PosInventoryViewProps> = ({
  items,
  currency,
  showPictures,
  onAddToCart,
  dateLabel,
  timeLabel,
}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'low' | 'printing_service' | 'printed_product' | 'stationery'>('all');
  const [showScanner, setShowScanner] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(item => {
      if (filter === 'low') {
        if (item.availableQty === null || item.availableQty > 10) return false;
      } else if (filter !== 'all' && item.itemType !== filter) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        (item.barcode || '').toLowerCase().includes(q)
      );
    });
  }, [items, query, filter]);

  const lowStockCount = useMemo(
    () => items.filter(i => i.availableQty !== null && i.availableQty <= 10).length,
    [items]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
        <div className="flex items-center gap-3">
          <div className="page-head-icon">
            <Package className="h-5 w-5" />
          </div>
          <div>
            <h1 className="page-title">
              Inventory
            </h1>
            <p className="page-subtitle mt-0.5">
              {items.length} products · {lowStockCount} low stock
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowScanner(v => !v)}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3.5 py-2 text-xs font-semibold transition ${
              showScanner
                ? 'border-brand-600 bg-brand-50 text-brand-700 dark:border-brand-500/40 dark:bg-brand-500/15 dark:text-brand-300'
                : 'border-hairline bg-paper text-ink-2 hover:border-brand-300 hover:bg-paper-subtle hover:text-ink-heading'
            }`}
          >
            <ScanLine className="h-4 w-4" />
            Barcode Lookup
          </button>
          <div className="hidden items-center gap-3 text-xs font-medium text-ink-3 sm:flex">
            <span className="tabular-nums">{dateLabel}</span>
            <span className="text-hairline-strong">|</span>
            <span className="tabular-nums">{timeLabel}</span>
          </div>
        </div>
      </div>

      {showScanner && (
        <div className="mb-4">
          <BarcodeScanner />
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Filter by product name, SKU, or barcode..."
            className="app-input py-2 pl-9 pr-4"
          />
        </div>
        {(
          [
            { id: 'all', label: 'All' },
            { id: 'low', label: `Low Stock (${lowStockCount})` },
            { id: 'printing_service', label: 'Printing Services' },
            { id: 'printed_product', label: 'Printed Products' },
            { id: 'stationery', label: 'Stationery' },
          ] as const
        ).map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilter(tab.id)}
            className={`shrink-0 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              filter === tab.id
                ? 'bg-brand-600 text-white shadow-xs'
                : 'border border-hairline bg-paper text-ink-2 hover:border-brand-300 hover:text-ink-heading dark:hover:border-brand-500/40'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="overflow-hidden rounded-lg border border-hairline bg-paper">
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Category</th>
                <th>SKU / Barcode</th>
                <th className="text-right">On Hand</th>
                <th className="text-right">Price</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-ink-3">
                    No matching products found.
                  </td>
                </tr>
              ) : (
                filtered.map(item => {
                  const isLow = item.availableQty !== null && item.availableQty <= 10;
                  const outOfStock = item.availableQty !== null && item.availableQty <= 0;
                  return (
                    <tr key={item.id}>
                      <td>
                        <div className="flex items-center gap-3">
                          {showPictures ? (
                            <ItemThumbnail src={item.imageUrl} alt={item.name} showPlaceholder size="sm" />
                          ) : (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-brand-200/70 bg-brand-50 text-xs font-bold text-brand-700 dark:border-brand-500/25 dark:bg-brand-500/15 dark:text-brand-300">
                              {item.name.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <div>
                            <div className="font-semibold text-ink-heading">{item.name}</div>
                            {item.variants.length > 0 && (
                              <div className="text-[11px] text-ink-3">
                                {item.variants.length} variants available
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="text-xs text-ink-2">
                        {categoryLabelForType(item.itemType)}
                      </td>
                      <td className="font-mono text-xs text-ink-3">
                        {item.sku || '—'}
                        {item.barcode ? ` · ${item.barcode}` : ''}
                      </td>
                      <td className="text-right tabular-nums">
                        {item.availableQty === null ? (
                          <span className="text-xs text-ink-3">Service</span>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 text-xs font-semibold ${
                              outOfStock
                                ? 'text-danger'
                                : isLow
                                  ? 'text-warning'
                                  : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {isLow && <AlertTriangle className="h-3 w-3" />}
                            {item.availableQty} {item.unitLabel || 'units'}
                          </span>
                        )}
                      </td>
                      <td className="text-right font-bold tabular-nums text-ink-heading">
                        {formatCurrency(item.salesPrice, currency)}
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          onClick={() => onAddToCart(item)}
                          disabled={outOfStock}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-brand-200 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700 transition hover:bg-brand-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Add
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

interface PosCustomersViewProps {
  customers: CatalogCustomer[];
  selectedCustomerId: string;
  currency: string;
  onSelectCustomer: (customer: CatalogCustomer) => void;
  dateLabel: string;
  timeLabel: string;
}

export const PosCustomersView: React.FC<PosCustomersViewProps> = ({
  customers,
  selectedCustomerId,
  currency,
  onSelectCustomer,
  dateLabel,
  timeLabel,
}) => {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      c =>
        c.name.toLowerCase().includes(q) ||
        c.companyName.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q)
    );
  }, [customers, query]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
        <div className="flex items-center gap-3">
          <div className="page-head-icon">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <h1 className="page-title">
              Customers
            </h1>
            <p className="page-subtitle mt-0.5">
              Select a customer to attach to the current sale
            </p>
          </div>
        </div>
        <div className="hidden items-center gap-3 text-xs font-medium text-ink-3 sm:flex">
          <span className="tabular-nums">{dateLabel}</span>
          <span className="text-hairline-strong">|</span>
          <span className="tabular-nums">{timeLabel}</span>
        </div>
      </div>

      <div className="relative mb-4 max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search customer name, phone, or email..."
          className="app-input py-2 pl-9 pr-4"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map(cust => {
          const isSelected = String(cust.id) === selectedCustomerId;
          return (
            <div
              key={cust.id}
              className={`flex flex-col justify-between rounded-lg border bg-paper p-4 transition ${
                isSelected
                  ? 'border-brand-600 ring-1 ring-brand-500/20'
                  : 'border-hairline hover:border-brand-300 dark:hover:border-brand-500/40'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-ink-heading">
                      {cust.name}
                    </div>
                    {cust.companyName && cust.companyName !== cust.name && (
                      <div className="truncate text-xs text-ink-3">
                        {cust.companyName}
                      </div>
                    )}
                  </div>
                  {cust.isTaxExempt && (
                    <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                      Tax Exempt
                    </span>
                  )}
                </div>
                <div className="mt-2 space-y-0.5 text-xs text-ink-3">
                  <div>{cust.phone || 'No phone on file'}</div>
                  <div className="truncate">{cust.email || 'No email on file'}</div>
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-hairline pt-3">
                <div className="text-xs tabular-nums">
                  <span className="text-ink-3">Balance </span>
                  <span className="font-bold text-ink-heading">
                    {formatCurrency(cust.balance, currency)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectCustomer(cust)}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                    isSelected
                      ? 'bg-brand-600 text-white'
                      : 'border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-600 hover:text-white dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-300'
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  {isSelected ? 'Selected' : 'Select'}
                </button>
              </div>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="col-span-full rounded-lg border border-dashed border-hairline-strong py-12 text-center text-sm text-ink-3">
            No customers match your search.
          </div>
        )}
      </div>
    </div>
  );
};

interface PosOrdersViewProps {
  orders: RecentOrder[];
  currency: string;
  onBackToReports?: () => void;
  onPrintReceipt: (order: RecentOrder) => void;
  onSendWhatsApp: (order: RecentOrder) => void;
  onVoidOrder: (order: RecentOrder) => void;
  dateLabel: string;
  timeLabel: string;
}

export const PosOrdersView: React.FC<PosOrdersViewProps> = ({
  orders,
  currency,
  onBackToReports,
  onPrintReceipt,
  onSendWhatsApp,
  onVoidOrder,
  dateLabel,
  timeLabel,
}) => {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter(
      o =>
        o.receiptNumber.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        o.tenderMode.toLowerCase().includes(q)
    );
  }, [orders, query]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
        <div className="flex items-center gap-3">
          {onBackToReports && (
            <button
              type="button"
              onClick={onBackToReports}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-hairline bg-paper text-ink-2 transition hover:border-brand-300 hover:bg-paper-subtle hover:text-ink-heading"
              aria-label="Back to Reports"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <div>
            <h1 className="page-title">
              Sales History
            </h1>
            <p className="page-subtitle mt-0.5">
              {orders.length} recent POS transactions
            </p>
          </div>
        </div>
        <div className="hidden items-center gap-3 text-xs font-medium text-ink-3 sm:flex">
          <span className="tabular-nums">{dateLabel}</span>
          <span className="text-hairline-strong">|</span>
          <span className="tabular-nums">{timeLabel}</span>
        </div>
      </div>

      <div className="relative mb-4 max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search receipt #, customer, or payment method..."
          className="app-input py-2 pl-9 pr-4"
        />
      </div>

      <div className="overflow-hidden rounded-lg border border-hairline bg-paper">
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Receipt #</th>
                <th>Date & Cashier</th>
                <th>Customer</th>
                <th>Payment</th>
                <th className="text-right">Total</th>
                <th>Status</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-ink-3">
                    No matching sales found.
                  </td>
                </tr>
              ) : (
                filtered.map(order => {
                  const isVoided = order.status === 'voided';
                  return (
                    <tr key={order.id}>
                      <td className="font-mono font-bold tabular-nums text-ink-heading">
                        {order.receiptNumber}
                      </td>
                      <td className="text-xs text-ink-3">
                        <div className="tabular-nums">{order.orderDate}</div>
                        <div>{order.cashierName}</div>
                      </td>
                      <td className="text-xs font-medium text-ink">
                        {order.customerName}
                      </td>
                      <td className="text-xs capitalize text-ink-2">
                        {order.tenders.length > 1
                          ? order.tenders.map(t => t.tenderMethod).join(' + ')
                          : order.tenderMode.replace('_', ' ')}
                      </td>
                      <td className="text-right font-bold tabular-nums text-ink-heading">
                        {formatCurrency(order.total, currency)}
                      </td>
                      <td>
                        <span
                          className={`inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold capitalize ${
                            isVoided
                              ? 'text-danger'
                              : order.status === 'on_account'
                                ? 'text-warning'
                                : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {isVoided ? <XCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                          {order.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onPrintReceipt(order)}
                            title="Print Receipt"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline text-ink-2 transition hover:bg-paper-inset hover:text-ink-heading"
                          >
                            <Printer className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSendWhatsApp(order)}
                            title="Send via WhatsApp"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline text-emerald-700 transition hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/10"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                          </button>
                          {!isVoided && (
                            <button
                              type="button"
                              onClick={() => onVoidOrder(order)}
                              title="Void Order"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline text-danger transition hover:bg-rose-50 dark:hover:bg-rose-500/10"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

interface PosSettingsViewProps {
  catalog: ApiPosCatalog | null;
  currency: string;
  onShiftChanged: () => void;
  dateLabel: string;
  timeLabel: string;
}

export const PosSettingsView: React.FC<PosSettingsViewProps> = ({
  catalog,
  currency,
  onShiftChanged,
  dateLabel,
  timeLabel,
}) => {
  const [subTab, setSubTab] = useState<'overview' | 'shifts' | 'suspended' | 'refunds' | 'promotions'>('overview');

  const tabs: Array<{ id: typeof subTab; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'overview', label: 'Register', icon: Settings },
    { id: 'shifts', label: 'Shifts & Drawer', icon: Clock },
    { id: 'suspended', label: 'Suspended Sales', icon: Pause },
    { id: 'refunds', label: 'Refunds', icon: RotateCcw },
    { id: 'promotions', label: 'Coupons', icon: Tag },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
        <div className="flex items-center gap-3">
          <div className="page-head-icon">
            <Settings className="h-5 w-5" />
          </div>
          <div>
            <h1 className="page-title">
              POS Settings
            </h1>
            <p className="page-subtitle mt-0.5">
              Manage shifts, refunds, suspended sales, coupons, and register options
            </p>
          </div>
        </div>
        <div className="hidden items-center gap-3 text-xs font-medium text-ink-3 sm:flex">
          <span className="tabular-nums">{dateLabel}</span>
          <span className="text-hairline-strong">|</span>
          <span className="tabular-nums">{timeLabel}</span>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap gap-1.5">
        {tabs.map(t => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                active
                  ? 'bg-brand-600 text-white shadow-xs'
                  : 'border border-hairline bg-paper text-ink-2 hover:border-brand-300 hover:text-ink-heading dark:hover:border-brand-500/40'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {subTab === 'overview' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-hairline bg-paper p-5">
            <div className="mb-3 flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-brand-600 dark:text-brand-400" />
              <h2 className="section-title">
                Accepted Payment Methods
              </h2>
            </div>
            <div className="divide-y divide-hairline text-sm">
              {[
                { label: 'Cash', enabled: catalog?.acceptedMethods?.cash !== false },
                { label: 'Credit / Debit Card', enabled: catalog?.acceptedMethods?.card !== false },
                { label: 'Mobile Money', enabled: catalog?.acceptedMethods?.mobile_money !== false },
                { label: 'Bank Transfer', enabled: catalog?.acceptedMethods?.bank_transfer !== false },
                { label: 'Split Payments', enabled: catalog?.posSettings?.allowSplitPayments !== false },
                { label: 'On Account (Credit Sales)', enabled: (catalog?.posSettings?.allowCreditSalesInPos ?? true) && catalog?.acceptedMethods?.on_account !== false },
              ].map(m => (
                <div key={m.label} className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-ink">{m.label}</span>
                  <span
                    className={`text-xs font-semibold ${
                      m.enabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-ink-3'
                    }`}
                  >
                    {m.enabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper p-5">
            <div className="mb-3 flex items-center gap-2">
              <Layers className="h-4 w-4 text-brand-600 dark:text-brand-400" />
              <h2 className="section-title">
                Register Configuration
              </h2>
            </div>
            <div className="divide-y divide-hairline text-sm">
              {[
                {
                  label: 'Allow price overrides in POS',
                  value: catalog?.posSettings?.allowPriceOverrideInPos ? 'Yes' : 'No',
                },
                {
                  label: 'Require open shift before checkout',
                  value: catalog?.posSettings?.requireShiftOpenForPos ? 'Required' : 'Optional',
                },
                {
                  label: 'Auto-add barcode scan items',
                  value: catalog?.posSettings?.barcodeScanAutoAdd ? 'Enabled' : 'Manual',
                },
                {
                  label: 'Default currency',
                  value: currency,
                },
                {
                  label: 'Connected deposit accounts',
                  value: String(catalog?.depositAccounts?.length ?? 0),
                },
              ].map(row => (
                <div key={row.label} className="flex items-center justify-between py-2.5">
                  <span className="text-ink-2">{row.label}</span>
                  <span className="font-semibold tabular-nums text-ink-heading">
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'shifts' && (
        <ShiftManager onShiftChange={() => onShiftChanged()} />
      )}

      {subTab === 'suspended' && (
        <SuspendedSalesView />
      )}

      {subTab === 'refunds' && (
        <RefundPanel />
      )}

      {subTab === 'promotions' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-hairline bg-paper p-5">
            <h2 className="section-title mb-3">
              Active Coupons & Promotions
            </h2>
            {(catalog?.activePromotions ?? []).length === 0 ? (
              <p className="py-6 text-sm text-ink-3">No active promotions configured.</p>
            ) : (
              <div className="space-y-2.5">
                {catalog?.activePromotions.map(promo => (
                  <div
                    key={promo.id}
                    className="flex items-center justify-between rounded-lg border border-hairline bg-paper-subtle p-3"
                  >
                    <div>
                      <div className="font-mono text-xs font-bold text-brand-700 dark:text-brand-300">{promo.code}</div>
                      <div className="text-sm font-medium text-ink-heading">
                        {promo.name}
                      </div>
                    </div>
                    <div className="text-right text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {promo.discountType === 'percentage'
                        ? `${promo.discountValue}% off`
                        : `${formatCurrency(promo.discountValue, currency)} off`}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-hairline bg-paper p-5">
            <h2 className="section-title mb-3">
              Active Referral Codes
            </h2>
            {(catalog?.activeReferralCodes ?? []).length === 0 ? (
              <p className="py-6 text-sm text-ink-3">No active referral codes configured.</p>
            ) : (
              <div className="space-y-2.5">
                {catalog?.activeReferralCodes.map(ref => (
                  <div
                    key={ref.id}
                    className="flex items-center justify-between rounded-lg border border-hairline bg-paper-subtle p-3"
                  >
                    <div>
                      <div className="font-mono text-xs font-bold text-brand-700 dark:text-brand-300">{ref.code}</div>
                      <div className="text-xs text-ink-3">
                        Referrer: {ref.referrerName}
                      </div>
                    </div>
                    <div className="text-right text-xs font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {ref.refereeDiscountType === 'percentage'
                        ? `${ref.refereeDiscountValue}% off`
                        : `${formatCurrency(ref.refereeDiscountValue, currency)} off`}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
