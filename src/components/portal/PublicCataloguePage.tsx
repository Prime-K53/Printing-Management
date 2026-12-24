import React, { useCallback, useEffect, useState } from 'react';
import {
  Search,
  Send,
  ShoppingBag,
  ArrowRight,
  CheckCircle2,
  X,
  Printer,
  Package,
  Sparkles,
  AlertCircle,
} from 'lucide-react';

interface PublicCatalogItem {
  itemId: number;
  sku: string;
  itemType: 'printed_product' | 'stationery' | 'printing_service';
  category: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  publicPrice: number | null;
  publicPriceFormatted: string;
  currencyCode: string;
  availability: 'available' | 'made_to_order' | 'low_availability' | 'temporarily_unavailable';
}

const AVAILABILITY_META: Record<
  PublicCatalogItem['availability'],
  { label: string; className: string }
> = {
  available: { label: 'Available', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  made_to_order: { label: 'Made to order', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  low_availability: { label: 'Limited stock', className: 'bg-orange-50 text-orange-700 border-orange-200' },
  temporarily_unavailable: {
    label: 'Currently unavailable',
    className: 'bg-slate-100 text-slate-600 border-slate-200',
  },
};

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `enq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const PublicCataloguePage: React.FC = () => {
  const [companyName, setCompanyName] = useState('Prime Printing');
  const [companyId, setCompanyId] = useState<number | null>(null);
  const [currencyCode, setCurrencyCode] = useState('MWK');
  const [categories, setCategories] = useState<string[]>([]);
  const [items, setItems] = useState<PublicCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedType, setSelectedType] = useState('');

  // Enquiry / quote request drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<PublicCatalogItem | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [enquiryType, setEnquiryType] = useState<'enquiry' | 'quote_request' | 'order_request'>(
    'quote_request'
  );
  const [contactName, setContactName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [preferredChannel, setPreferredChannel] = useState<'whatsapp' | 'email' | 'phone'>('whatsapp');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);
  const [idemKey, setIdemKey] = useState(makeIdempotencyKey);

  const loadCatalogue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (selectedCategory) qs.set('category', selectedCategory);
      if (selectedType) qs.set('itemType', selectedType);
      if (search.trim()) qs.set('search', search.trim());
      const urlParams = new URLSearchParams(window.location.search);
      const cid = urlParams.get('companyId');
      if (cid) qs.set('companyId', cid);

      const res = await fetch(`/api/public/catalogue?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not load catalogue');
      setCompanyName(data.company?.name || 'Prime Printing');
      setCompanyId(data.company?.id ?? null);
      setCurrencyCode(data.company?.currencyCode || 'MWK');
      setCategories(Array.isArray(data.categories) ? data.categories : []);
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (err: any) {
      setError(err?.message || 'Unable to load product catalogue right now.');
    } finally {
      setLoading(false);
    }
  }, [selectedCategory, selectedType, search]);

  useEffect(() => {
    const t = window.setTimeout(loadCatalogue, 180);
    return () => window.clearTimeout(t);
  }, [loadCatalogue]);

  const openEnquiry = (item: PublicCatalogItem | null) => {
    setSelectedItem(item);
    setEnquiryType(item ? 'quote_request' : 'enquiry');
    setQuantity('1');
    setSubmitError(null);
    setSubmittedRef(null);
    setIdemKey(makeIdempotencyKey());
    setDrawerOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    try {
      const qtyNum = Math.max(1, Number(quantity) || 1);
      const res = await fetch('/api/public/enquiries', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          companyId: companyId ?? undefined,
          enquiryType,
          contactName: contactName.trim(),
          organizationName: organizationName.trim() || undefined,
          contactEmail: contactEmail.trim() || undefined,
          contactPhone: contactPhone.trim() || undefined,
          preferredChannel,
          message: message.trim() || undefined,
          requestedItems: selectedItem ? [{ itemId: selectedItem.itemId, quantity: qtyNum }] : [],
          idempotencyKey: idemKey,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not submit request');
      setSubmittedRef(data.enquiry?.enquiry_number || 'Submitted');
    } catch (err: any) {
      setSubmitError(err?.message || 'Submission failed. Please check your details and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const typeIcon = (t: PublicCatalogItem['itemType']) => {
    if (t === 'printed_product') return <Printer className="h-4 w-4 text-[#0f4c4a]" />;
    if (t === 'stationery') return <Package className="h-4 w-4 text-[#0f4c4a]" />;
    return <Sparkles className="h-4 w-4 text-[#0f4c4a]" />;
  };

  return (
    <div className="min-h-screen bg-[#faf8f4] text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-[#0f4c4a] text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#d99a1c] font-bold text-[#0f4c4a]">
              PP
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-bold tracking-wide">{companyName}</div>
              <div className="text-[11px] text-teal-100/90">Quality • Reliable • Affordable.</div>
            </div>
          </div>
          <nav className="flex items-center gap-2 text-xs font-semibold">
            <button
              type="button"
              onClick={() => openEnquiry(null)}
              className="rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 text-white transition hover:bg-white/20"
            >
              General Enquiry
            </button>
            <a
              href="/portal"
              className="inline-flex items-center gap-1 rounded-lg bg-[#d99a1c] px-3 py-1.5 text-[#0f4c4a] transition hover:bg-amber-400"
            >
              Customer Portal
              <ArrowRight className="h-3.5 w-3.5" />
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <section className="mb-6 flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-tight text-[#0f4c4a] sm:text-2xl">
              Product &amp; Print Services Catalogue
            </h1>
            <p className="max-w-2xl text-xs text-slate-600 sm:text-sm">
              Browse stationery, printed products, and printing services. Submit a quote or order
              request directly into our sales desk — final pricing and availability are confirmed on
              your formal quotation.
            </p>
          </div>
          <a
            href="/"
            className="shrink-0 text-xs font-medium text-slate-500 underline-offset-2 hover:text-[#0f4c4a] hover:underline"
          >
            Staff ERP Sign In
          </a>
        </section>

        <section className="mb-6 flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search stationery, books, banners, services, or SKU..."
              className="h-9 w-full rounded-lg border border-slate-300 bg-[#faf8f4] pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0f4c4a] focus:outline-none"
            />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <select
              aria-label="Filter by product type"
              value={selectedType}
              onChange={e => setSelectedType(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 focus:border-[#0f4c4a] focus:outline-none sm:w-auto"
            >
              <option value="">All types</option>
              <option value="printed_product">Printed Products</option>
              <option value="stationery">Stationery</option>
              <option value="printing_service">Printing Services</option>
            </select>
            <select
              aria-label="Filter by category"
              value={selectedCategory}
              onChange={e => setSelectedCategory(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 focus:border-[#0f4c4a] focus:outline-none sm:w-auto"
            >
              <option value="">All categories</option>
              {categories.map(c => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </section>

        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map(i => (
              <div key={i} className="h-44 animate-pulse rounded-xl border border-slate-200 bg-white p-4" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center">
            <ShoppingBag className="mx-auto mb-3 h-8 w-8 text-slate-400" />
            <h2 className="text-sm font-semibold text-slate-800">No matching products found</h2>
            <p className="mt-1 text-xs text-slate-500">
              Try clearing your search filter or send us a custom print enquiry.
            </p>
            <button
              type="button"
              onClick={() => openEnquiry(null)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#0f4c4a] px-4 py-2 text-xs font-semibold text-white hover:bg-teal-900"
            >
              <Send className="h-3.5 w-3.5" />
              Request a Custom Quote
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map(item => {
              const av = AVAILABILITY_META[item.availability] || AVAILABILITY_META.available;
              return (
                <article
                  key={item.itemId}
                  className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition hover:border-[#0f4c4a]/40 hover:shadow"
                >
                  {item.imageUrl && (
                    <div className="h-36 w-full overflow-hidden border-b border-slate-100 bg-slate-100">
                      <img
                        src={item.imageUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    </div>
                  )}
                  <div className="flex flex-1 flex-col p-4">
                    <div className="mb-2 flex items-start justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 uppercase">
                        {typeIcon(item.itemType)}
                        {item.category}
                      </span>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${av.className}`}
                      >
                        {av.label}
                      </span>
                    </div>
                    <h2 className="text-sm font-bold text-slate-900">{item.title}</h2>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400">SKU: {item.sku}</div>
                    {item.description && (
                      <p className="mt-2 line-clamp-2 text-xs text-slate-600">{item.description}</p>
                    )}
                    <div className="mt-auto flex items-end justify-between gap-2 pt-4">
                      <div>
                        <div className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                          Guide price
                        </div>
                        <div className="text-sm font-bold text-[#0f4c4a] tabular-nums">
                          {item.publicPrice != null
                            ? `${currencyCode} ${item.publicPriceFormatted}`
                            : 'Request quote'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => openEnquiry(item)}
                        className="rounded-lg bg-[#0f4c4a] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-teal-900"
                      >
                        Request Quote
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/45"
          role="dialog"
          aria-modal="true"
          aria-label="Submit Quote or Order Request"
        >
          <div className="flex h-full w-full max-w-md flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#0f4c4a] px-5 py-3.5 text-white">
              <div>
                <h2 className="text-sm font-bold">
                  {selectedItem ? 'Request Quote / Order' : 'General Enquiry'}
                </h2>
                <p className="text-[11px] text-teal-100">
                  Reviewed by our sales team — no payment charged online.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close drawer"
                className="rounded-lg p-1.5 hover:bg-white/15"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {submittedRef ? (
                <div className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-900">
                  <CheckCircle2 className="h-8 w-8 text-emerald-600" />
                  <div>
                    <h3 className="text-sm font-bold">Request Received</h3>
                    <p className="mt-1 text-xs leading-relaxed">
                      Reference: <span className="font-mono font-bold">{submittedRef}</span>. Our
                      team will review your requirements and confirm pricing via your preferred
                      channel.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    className="w-full rounded-lg bg-[#0f4c4a] px-4 py-2 text-xs font-semibold text-white"
                  >
                    Return to Catalogue
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
                  {selectedItem && (
                    <div className="rounded-lg border border-slate-200 bg-[#faf8f4] p-3">
                      <div className="font-semibold text-slate-900">{selectedItem.title}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {selectedItem.sku} •{' '}
                        {selectedItem.publicPrice != null
                          ? `${currencyCode} ${selectedItem.publicPriceFormatted}`
                          : 'Quote on request'}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="font-semibold text-slate-700">Request type</span>
                      <select
                        value={enquiryType}
                        onChange={e => setEnquiryType(e.target.value as any)}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5"
                      >
                        <option value="quote_request">Quotation Request</option>
                        <option value="order_request">Order Request</option>
                        <option value="enquiry">General Enquiry</option>
                      </select>
                    </label>
                    {selectedItem && (
                      <label className="block">
                        <span className="font-semibold text-slate-700">Quantity</span>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          required
                          value={quantity}
                          onChange={e => setQuantity(e.target.value)}
                          className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 tabular-nums"
                        />
                      </label>
                    )}
                  </div>

                  <label className="block">
                    <span className="font-semibold text-slate-700">Your name *</span>
                    <input
                      type="text"
                      required
                      value={contactName}
                      onChange={e => setContactName(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5"
                    />
                  </label>

                  <label className="block">
                    <span className="font-semibold text-slate-700">School / Organization</span>
                    <input
                      type="text"
                      value={organizationName}
                      onChange={e => setOrganizationName(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5"
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="font-semibold text-slate-700">Phone / WhatsApp</span>
                      <input
                        type="tel"
                        value={contactPhone}
                        onChange={e => setContactPhone(e.target.value)}
                        placeholder="+265..."
                        className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5"
                      />
                    </label>
                    <label className="block">
                      <span className="font-semibold text-slate-700">Email</span>
                      <input
                        type="email"
                        value={contactEmail}
                        onChange={e => setContactEmail(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5"
                      />
                    </label>
                  </div>

                  <label className="block">
                    <span className="font-semibold text-slate-700">Preferred reply channel</span>
                    <select
                      value={preferredChannel}
                      onChange={e => setPreferredChannel(e.target.value as any)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5"
                    >
                      <option value="whatsapp">WhatsApp</option>
                      <option value="email">Email</option>
                      <option value="phone">Phone Call</option>
                    </select>
                  </label>

                  <label className="block">
                    <span className="font-semibold text-slate-700">Specifications / Notes</span>
                    <textarea
                      rows={3}
                      value={message}
                      onChange={e => setMessage(e.target.value)}
                      placeholder="Paper size, binding, colors, learner count, or desired delivery date..."
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2"
                    />
                  </label>

                  {submitError && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                      {submitError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#0f4c4a] text-xs font-bold text-white transition hover:bg-teal-900 disabled:opacity-60"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {submitting ? 'Submitting...' : 'Submit Request'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
