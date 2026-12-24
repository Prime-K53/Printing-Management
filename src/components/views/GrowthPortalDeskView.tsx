import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Globe,
  Inbox,
  RefreshCw,
  ShieldCheck,
  Store,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import {
  catalogueAdminApi,
  enquiriesApi,
  portalAdminApi,
  type AdminCatalogItem,
  type AdminPaymentNotification,
  type PortalAdminUser,
  type PublicEnquiryRecord,
} from '../../services/phase2Api';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, LoadingState, PageHeader, PageShell, StatusBadge, Tabs } from '../common/ui';

type DeskTab = 'enquiries' | 'catalogue' | 'payments' | 'portal_users';

export const GrowthPortalDeskView: React.FC = () => {
  const { companyProfile, customers } = useAccounting();
  const currency = companyProfile.currency || 'MWK';
  const { hasPermission } = useAuth();

  const canManageCatalogue = hasPermission('catalogue:manage');
  const canManagePortal = hasPermission('portal:manage');
  const canReviewPayments = hasPermission('payments:allocate');
  const canWriteQuotes = hasPermission('estimates:write');
  const canWriteCustomers = hasPermission('customers:write');

  const [tab, setTab] = useState<DeskTab>('enquiries');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Enquiries
  const [enquiries, setEnquiries] = useState<PublicEnquiryRecord[]>([]);
  const [enqFilter, setEnqFilter] = useState<string>('');
  const [convertTarget, setConvertTarget] = useState<PublicEnquiryRecord | null>(null);
  const [convertCustomerId, setConvertCustomerId] = useState('');

  // Catalogue
  const [catalogItems, setCatalogItems] = useState<AdminCatalogItem[]>([]);
  const [editingItem, setEditingItem] = useState<AdminCatalogItem | null>(null);
  const [catDraft, setCatDraft] = useState({
    isPublished: false,
    publicCategory: 'General',
    publicTitle: '',
    publicDescription: '',
    publicImageUrl: '',
    publicPriceOverride: '',
    availabilityLabel: 'available' as AdminCatalogItem['availabilityLabel'],
    sortOrder: 0,
  });

  // Payment Claims
  const [claims, setClaims] = useState<AdminPaymentNotification[]>([]);
  const [claimFilter, setClaimFilter] = useState('pending_verification');
  const [reviewNote, setReviewNote] = useState('');
  const [reviewingId, setReviewingId] = useState<number | null>(null);

  // Portal Users
  const [portalUsers, setPortalUsers] = useState<PortalAdminUser[]>([]);
  const [showNewUser, setShowNewUser] = useState(false);
  const [newUser, setNewUser] = useState({
    customerId: '',
    fullName: '',
    email: '',
    phone: '',
    password: '',
    portalRole: 'customer_member' as PortalAdminUser['portalRole'],
    canViewConsolidated: false,
  });

  const loadTab = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 'enquiries') {
        const res = await enquiriesApi.list({ status: enqFilter || undefined, limit: 100 });
        setEnquiries(res.enquiries || []);
      } else if (tab === 'catalogue' && canManageCatalogue) {
        const res = await catalogueAdminApi.listItems();
        setCatalogItems(res.items || []);
      } else if (tab === 'payments' && canManagePortal) {
        const res = await portalAdminApi.listPaymentNotifications(claimFilter || undefined);
        setClaims(res.notifications || []);
      } else if (tab === 'portal_users' && canManagePortal) {
        const res = await portalAdminApi.listUsers();
        setPortalUsers(res.users || []);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load data.');
    } finally {
      setLoading(false);
    }
  }, [tab, enqFilter, claimFilter, canManageCatalogue, canManagePortal]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  const handleUpdateEnquiry = async (id: number, status: string) => {
    setError(null);
    setNotice(null);
    try {
      await enquiriesApi.update(id, { status });
      setNotice(`Enquiry status updated to ${status}.`);
      await loadTab();
    } catch (err: any) {
      setError(err?.message || 'Failed to update enquiry.');
    }
  };

  const handleConvertEnquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertTarget || !convertCustomerId) return;
    setError(null);
    setNotice(null);
    try {
      const res = await enquiriesApi.convertToQuote(convertTarget.id, {
        customerId: Number(convertCustomerId),
      });
      setNotice(
        `Draft quotation ${res.quote?.quote_number || ''} created from ${convertTarget.enquiryNumber}.`
      );
      setConvertTarget(null);
      setConvertCustomerId('');
      await loadTab();
    } catch (err: any) {
      setError(err?.message || 'Could not convert enquiry to quotation.');
    }
  };

  const startEditCatalog = (item: AdminCatalogItem) => {
    setEditingItem(item);
    setCatDraft({
      isPublished: item.isPublished,
      publicCategory: item.publicCategory || 'General',
      publicTitle: item.publicTitle || item.name,
      publicDescription: item.publicDescription || '',
      publicImageUrl: item.publicImageUrl || '',
      publicPriceOverride: item.publicPriceOverride != null ? String(item.publicPriceOverride) : '',
      availabilityLabel: item.availabilityLabel || 'available',
      sortOrder: item.sortOrder || 0,
    });
  };

  const handleSaveCatalogItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    setError(null);
    setNotice(null);
    try {
      await catalogueAdminApi.upsertItem(editingItem.itemId, {
        isPublished: catDraft.isPublished,
        publicCategory: catDraft.publicCategory.trim() || 'General',
        publicTitle: catDraft.publicTitle.trim() || null,
        publicDescription: catDraft.publicDescription.trim() || null,
        publicImageUrl: catDraft.publicImageUrl.trim() || null,
        publicPriceOverride: catDraft.publicPriceOverride.trim() || null,
        availabilityLabel: catDraft.availabilityLabel,
        sortOrder: Number(catDraft.sortOrder) || 0,
      });
      setNotice(`Catalogue settings saved for ${editingItem.sku}.`);
      setEditingItem(null);
      await loadTab();
    } catch (err: any) {
      setError(err?.message || 'Failed to update catalogue item.');
    }
  };

  const handleReviewClaim = async (id: number, decision: 'verified' | 'rejected') => {
    setError(null);
    setNotice(null);
    try {
      const res = await portalAdminApi.reviewPaymentNotification(id, {
        decision,
        reviewNote: reviewNote.trim() || null,
      });
      setNotice(
        `Claim marked ${decision}. ${res.financialPostingNote || 'Post actual receipts through Payments.'}`
      );
      setReviewingId(null);
      setReviewNote('');
      await loadTab();
    } catch (err: any) {
      setError(err?.message || 'Failed to review payment claim.');
    }
  };

  const handleCreatePortalUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await portalAdminApi.createUser({
        customerId: Number(newUser.customerId),
        fullName: newUser.fullName.trim(),
        email: newUser.email.trim(),
        phone: newUser.phone.trim() || null,
        password: newUser.password,
        portalRole: newUser.portalRole,
        canViewConsolidated: newUser.canViewConsolidated,
      });
      setNotice(`Portal account created for ${newUser.email}.`);
      setNewUser({
        customerId: '',
        fullName: '',
        email: '',
        phone: '',
        password: '',
        portalRole: 'customer_member',
        canViewConsolidated: false,
      });
      setShowNewUser(false);
      await loadTab();
    } catch (err: any) {
      setError(err?.message || 'Failed to create portal user.');
    }
  };

  const handleTogglePortalUser = async (u: PortalAdminUser) => {
    setError(null);
    setNotice(null);
    try {
      await portalAdminApi.setUserActive(u.id, !u.isActive);
      setNotice(
        `${u.email} ${!u.isActive ? 'activated' : 'deactivated (active sessions revoked immediately)'}.`
      );
      await loadTab();
    } catch (err: any) {
      setError(err?.message || 'Failed to update portal account.');
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Online Catalogue & Customer Portal"
        subtitle="Manage public storefront items, incoming quote/order requests, customer portal users, and manual payment claims."
        icon={<Globe className="h-5 w-5 text-[#0f4c4a]" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/catalogue"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Store className="h-3.5 w-3.5" /> Public Catalogue <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href="/portal"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#0f4c4a] px-3 text-xs font-semibold text-white hover:bg-teal-900"
            >
              <ShieldCheck className="h-3.5 w-3.5" /> Customer Portal <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        }
      />

      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}
      {notice && (
        <InlineAlert tone="success" onDismiss={() => setNotice(null)}>
          {notice}
        </InlineAlert>
      )}

      <div className="surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <Tabs<DeskTab>
            ariaLabel="Portal and catalogue sections"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'enquiries', label: 'Enquiries & Requests', icon: <Inbox className="h-3.5 w-3.5" /> },
              ...(canManageCatalogue
                ? [{ id: 'catalogue' as DeskTab, label: 'Public Catalogue', icon: <Store className="h-3.5 w-3.5" /> }]
                : []),
              ...(canManagePortal
                ? [
                    { id: 'payments' as DeskTab, label: 'Payment Claims', icon: <CreditCard className="h-3.5 w-3.5" /> },
                    { id: 'portal_users' as DeskTab, label: 'Portal Users', icon: <Users className="h-3.5 w-3.5" /> },
                  ]
                : []),
            ]}
          />
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadTab()}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
        </div>

        <div className="p-4 text-xs">
          {loading ? (
            <LoadingState label="Loading..." />
          ) : tab === 'enquiries' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  aria-label="Filter enquiries by status"
                  value={enqFilter}
                  onChange={e => setEnqFilter(e.target.value)}
                  className="app-input w-full sm:w-48"
                >
                  <option value="">All statuses</option>
                  <option value="new">New</option>
                  <option value="reviewing">Reviewing</option>
                  <option value="quoted">Quoted</option>
                  <option value="converted">Converted</option>
                  <option value="rejected">Rejected</option>
                  <option value="closed">Closed</option>
                </select>
                <span className="text-[11px] text-slate-500">
                  Public requests never auto-create invoices or GL entries.
                </span>
              </div>

              {convertTarget && (
                <form
                  onSubmit={handleConvertEnquiry}
                  className="flex flex-col gap-3 rounded-xl border border-[#0f4c4a]/30 bg-teal-50/40 p-4 sm:flex-row sm:items-end dark:border-teal-800 dark:bg-teal-950/20"
                >
                  <div className="flex-1">
                    <div className="mb-1 font-bold text-[#0f4c4a] dark:text-teal-300">
                      Convert {convertTarget.enquiryNumber} to Draft Quotation
                    </div>
                    <select
                      required
                      value={convertCustomerId}
                      onChange={e => setConvertCustomerId(e.target.value)}
                      className="app-input"
                    >
                      <option value="">Select ERP customer...</option>
                      {customers.map(c => (
                        <option key={c.id} value={c.id}>
                          {c.companyName || c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConvertTarget(null)}>
                      Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="sm">
                      Create Draft Quote
                    </Button>
                  </div>
                </form>
              )}

              <div className="overflow-x-auto">
                <table className="data-table min-w-[760px]">
                  <thead>
                    <tr>
                      <th>Ref #</th>
                      <th>Contact</th>
                      <th>Type / Source</th>
                      <th>Items / Message</th>
                      <th>Status</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {enquiries.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">
                          No enquiries found.
                        </td>
                      </tr>
                    ) : (
                      enquiries.map(e => {
                        const waDigits = e.contactPhone ? e.contactPhone.replace(/[^\d]/g, '') : '';
                        return (
                          <tr key={e.id}>
                            <td className="font-mono font-semibold">{e.enquiryNumber}</td>
                            <td>
                              <div className="font-semibold">{e.contactName}</div>
                              <div className="text-[11px] text-slate-500">
                                {e.organizationName ? `${e.organizationName} • ` : ''}
                                {e.contactPhone || e.contactEmail || '—'}
                              </div>
                            </td>
                            <td className="capitalize">
                              <div>{e.enquiryType.replace(/_/g, ' ')}</div>
                              <div className="text-[11px] text-slate-500">{e.sourceChannel.replace(/_/g, ' ')}</div>
                            </td>
                            <td className="max-w-xs">
                              {e.requestedItems.length > 0 && (
                                <div className="mb-0.5 text-[11px] font-medium">
                                  {e.requestedItems.map(i => `${i.quantity}× ${i.description}`).join(', ')}
                                </div>
                              )}
                              <div className="truncate text-[11px] text-slate-500">{e.message || '—'}</div>
                            </td>
                            <td>
                              <StatusBadge
                                tone={
                                  e.status === 'quoted' || e.status === 'converted'
                                    ? 'success'
                                    : e.status === 'rejected'
                                    ? 'danger'
                                    : e.status === 'new'
                                    ? 'warning'
                                    : 'neutral'
                                }
                              >
                                {e.status}
                              </StatusBadge>
                            </td>
                            <td className="text-right">
                              <div className="inline-flex flex-wrap justify-end gap-1.5">
                                {waDigits.length >= 7 && (
                                  <a
                                    href={`https://wa.me/${waDigits}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                                  >
                                    WhatsApp
                                  </a>
                                )}
                                {canWriteQuotes && !e.convertedQuoteId && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="primary"
                                    onClick={() => {
                                      setConvertTarget(e);
                                      setConvertCustomerId(e.customerId ? String(e.customerId) : '');
                                    }}
                                  >
                                    To Quote
                                  </Button>
                                )}
                                {canWriteCustomers && e.status === 'new' && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => void handleUpdateEnquiry(e.id, 'reviewing')}
                                  >
                                    Review
                                  </Button>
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
          ) : tab === 'catalogue' ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300">
                Only printed products, stationery, and printing services appear here. Raw materials, FIFO costs,
                margins, and supplier details are strictly excluded by server and database rules.
              </div>

              {editingItem && (
                <form
                  onSubmit={handleSaveCatalogItem}
                  className="space-y-3 rounded-xl border border-[#0f4c4a]/30 bg-teal-50/40 p-4 dark:border-teal-800 dark:bg-teal-950/20"
                >
                  <div className="font-bold text-[#0f4c4a] dark:text-teal-300">
                    Edit Storefront Listing: {editingItem.sku} — {editingItem.name}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="font-semibold">Category</span>
                      <input
                        className="app-input mt-1"
                        value={catDraft.publicCategory}
                        onChange={e => setCatDraft(d => ({ ...d, publicCategory: e.target.value }))}
                      />
                    </label>
                    <label className="block">
                      <span className="font-semibold">Public Title</span>
                      <input
                        className="app-input mt-1"
                        value={catDraft.publicTitle}
                        onChange={e => setCatDraft(d => ({ ...d, publicTitle: e.target.value }))}
                      />
                    </label>
                    <label className="block">
                      <span className="font-semibold">Availability</span>
                      <select
                        className="app-input mt-1"
                        value={catDraft.availabilityLabel}
                        onChange={e =>
                          setCatDraft(d => ({
                            ...d,
                            availabilityLabel: e.target.value as AdminCatalogItem['availabilityLabel'],
                          }))
                        }
                      >
                        <option value="available">Available</option>
                        <option value="made_to_order">Made to order</option>
                        <option value="low_availability">Limited stock</option>
                        <option value="temporarily_unavailable">Currently unavailable</option>
                      </select>
                    </label>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="font-semibold">Price Override (optional)</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        className="app-input mt-1"
                        placeholder={`Base: ${editingItem.baseSalesPrice}`}
                        value={catDraft.publicPriceOverride}
                        onChange={e => setCatDraft(d => ({ ...d, publicPriceOverride: e.target.value }))}
                      />
                    </label>
                    <label className="block">
                      <span className="font-semibold">Image URL (https:// or /...)</span>
                      <input
                        className="app-input mt-1"
                        value={catDraft.publicImageUrl}
                        onChange={e => setCatDraft(d => ({ ...d, publicImageUrl: e.target.value }))}
                      />
                    </label>
                    <label className="flex items-center gap-2 pt-5 font-semibold">
                      <input
                        type="checkbox"
                        checked={catDraft.isPublished}
                        onChange={e => setCatDraft(d => ({ ...d, isPublished: e.target.checked }))}
                      />
                      Publish on /catalogue
                    </label>
                  </div>
                  <label className="block">
                    <span className="font-semibold">Public Description</span>
                    <textarea
                      rows={2}
                      className="app-input mt-1 h-auto py-2"
                      value={catDraft.publicDescription}
                      onChange={e => setCatDraft(d => ({ ...d, publicDescription: e.target.value }))}
                    />
                  </label>
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setEditingItem(null)}>
                      Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="sm">
                      Save Listing
                    </Button>
                  </div>
                </form>
              )}

              <div className="overflow-x-auto">
                <table className="data-table min-w-[700px]">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Item / Public Title</th>
                      <th>Type &amp; Category</th>
                      <th className="text-right">Guide Price</th>
                      <th>Status</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {catalogItems.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">
                          No sellable inventory items found.
                        </td>
                      </tr>
                    ) : (
                      catalogItems.map(item => (
                        <tr key={item.itemId}>
                          <td className="font-mono font-semibold">{item.sku}</td>
                          <td>
                            <div className="font-semibold">{item.publicTitle}</div>
                            <div className="text-[11px] text-slate-500">{item.name}</div>
                          </td>
                          <td>
                            <div className="capitalize">{item.itemType.replace(/_/g, ' ')}</div>
                            <div className="text-[11px] text-slate-500">{item.publicCategory}</div>
                          </td>
                          <td className="numeric-cell font-mono tabular-nums">
                            {formatCurrency(item.publicPriceOverride ?? item.baseSalesPrice, currency)}
                          </td>
                          <td>
                            <StatusBadge tone={item.isPublished ? 'success' : 'neutral'}>
                              {item.isPublished ? 'Published' : 'Hidden'}
                            </StatusBadge>
                          </td>
                          <td className="text-right">
                            <Button type="button" variant="secondary" size="sm" onClick={() => startEditCatalog(item)}>
                              Configure
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : tab === 'payments' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                <div className="inline-flex items-center gap-2 font-medium">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    <strong>Manual verification only:</strong> Verifying a portal payment claim does NOT post journals
                    or settle invoices. Always post the official receipt through the Payments module.
                  </span>
                </div>
                <select
                  value={claimFilter}
                  onChange={e => setClaimFilter(e.target.value)}
                  className="app-input w-full bg-white sm:w-48"
                >
                  <option value="pending_verification">Pending Verification</option>
                  <option value="verified">Verified</option>
                  <option value="rejected">Rejected</option>
                  <option value="">All Claims</option>
                </select>
              </div>

              <div className="overflow-x-auto">
                <table className="data-table min-w-[760px]">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Reference</th>
                      <th>Invoice</th>
                      <th className="text-right">Amount Claimed</th>
                      <th>Status</th>
                      <th className="text-right">Review</th>
                    </tr>
                  </thead>
                  <tbody>
                    {claims.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">
                          No payment claims in this filter.
                        </td>
                      </tr>
                    ) : (
                      claims.map(cl => (
                        <tr key={cl.id}>
                          <td>
                            <div className="font-semibold">{cl.customerName}</div>
                            <div className="text-[11px] text-slate-500">
                              {cl.paymentDate} • {cl.paymentMethod.replace(/_/g, ' ')}
                            </div>
                          </td>
                          <td className="font-mono font-semibold">{cl.referenceNumber}</td>
                          <td className="font-mono">{cl.invoiceNumber || 'General'}</td>
                          <td className="numeric-cell font-mono font-bold tabular-nums">
                            {formatCurrency(cl.amountClaimed, cl.currencyCode || currency)}
                          </td>
                          <td>
                            <StatusBadge
                              tone={
                                cl.status === 'verified'
                                  ? 'success'
                                  : cl.status === 'rejected'
                                  ? 'danger'
                                  : 'warning'
                              }
                            >
                              {cl.status.replace(/_/g, ' ')}
                            </StatusBadge>
                          </td>
                          <td className="text-right">
                            {canReviewPayments && cl.status === 'pending_verification' ? (
                              reviewingId === cl.id ? (
                                <div className="flex flex-col items-end gap-1.5">
                                  <input
                                    type="text"
                                    placeholder="Verification note..."
                                    value={reviewNote}
                                    onChange={e => setReviewNote(e.target.value)}
                                    className="app-input w-48"
                                  />
                                  <div className="flex gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="primary"
                                      onClick={() => void handleReviewClaim(cl.id, 'verified')}
                                    >
                                      <CheckCircle2 className="h-3.5 w-3.5" /> Verify
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="danger"
                                      onClick={() => void handleReviewClaim(cl.id, 'rejected')}
                                    >
                                      <XCircle className="h-3.5 w-3.5" /> Reject
                                    </Button>
                                  </div>
                                </div>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => setReviewingId(cl.id)}
                                >
                                  Review
                                </Button>
                              )
                            ) : (
                              <span className="text-[11px] text-slate-500">{cl.reviewNote || '—'}</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex justify-end">
                <Button type="button" variant="primary" size="sm" onClick={() => setShowNewUser(v => !v)}>
                  <UserPlus className="h-3.5 w-3.5" /> New Portal User
                </Button>
              </div>

              {showNewUser && (
                <form
                  onSubmit={handleCreatePortalUser}
                  className="space-y-3 rounded-xl border border-[#0f4c4a]/30 bg-teal-50/40 p-4 dark:border-teal-800 dark:bg-teal-950/20"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="font-semibold">Customer Account *</span>
                      <select
                        required
                        className="app-input mt-1"
                        value={newUser.customerId}
                        onChange={e => setNewUser(u => ({ ...u, customerId: e.target.value }))}
                      >
                        <option value="">Select customer...</option>
                        {customers.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.companyName || c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="font-semibold">Full Name *</span>
                      <input
                        required
                        className="app-input mt-1"
                        value={newUser.fullName}
                        onChange={e => setNewUser(u => ({ ...u, fullName: e.target.value }))}
                      />
                    </label>
                    <label className="block">
                      <span className="font-semibold">Email *</span>
                      <input
                        type="email"
                        required
                        className="app-input mt-1"
                        value={newUser.email}
                        onChange={e => setNewUser(u => ({ ...u, email: e.target.value }))}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="font-semibold">Temporary Password (min 8 chars) *</span>
                      <input
                        type="password"
                        required
                        minLength={8}
                        className="app-input mt-1"
                        value={newUser.password}
                        onChange={e => setNewUser(u => ({ ...u, password: e.target.value }))}
                      />
                    </label>
                    <label className="block">
                      <span className="font-semibold">Portal Role</span>
                      <select
                        className="app-input mt-1"
                        value={newUser.portalRole}
                        onChange={e =>
                          setNewUser(u => ({ ...u, portalRole: e.target.value as PortalAdminUser['portalRole'] }))
                        }
                      >
                        <option value="customer_admin">Customer Admin</option>
                        <option value="customer_member">Customer Member</option>
                        <option value="department_viewer">Department Viewer (Read-only)</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-2 pt-5 font-semibold">
                      <input
                        type="checkbox"
                        checked={newUser.canViewConsolidated}
                        onChange={e => setNewUser(u => ({ ...u, canViewConsolidated: e.target.checked }))}
                      />
                      Allow consolidated statements
                    </label>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setShowNewUser(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="sm">
                      Create Account
                    </Button>
                  </div>
                </form>
              )}

              <div className="overflow-x-auto">
                <table className="data-table min-w-[680px]">
                  <thead>
                    <tr>
                      <th>Name / Email</th>
                      <th>Customer Account</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portalUsers.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-400">
                          No customer portal users configured yet.
                        </td>
                      </tr>
                    ) : (
                      portalUsers.map(u => (
                        <tr key={u.id}>
                          <td>
                            <div className="font-semibold">{u.fullName}</div>
                            <div className="font-mono text-[11px] text-slate-500">{u.email}</div>
                          </td>
                          <td>{u.customerName}</td>
                          <td className="capitalize">{u.portalRole.replace(/_/g, ' ')}</td>
                          <td>
                            <StatusBadge tone={u.isActive ? 'success' : 'danger'}>
                              {u.isActive ? 'Active' : 'Disabled'}
                            </StatusBadge>
                          </td>
                          <td className="text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant={u.isActive ? 'danger' : 'secondary'}
                              onClick={() => void handleTogglePortalUser(u)}
                            >
                              {u.isActive ? 'Disable & Revoke' : 'Activate'}
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </PageShell>
  );
};
