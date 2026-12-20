import React, { useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { commercialApi, type ApiCustomerSegment, type ApiPriceList } from '../../services/commercialApi';
import {
  schoolLocationsApi,
  type SchoolDistrictItem,
  type SchoolZoneItem,
} from '../../services/schoolLocationsApi';
import { SchoolLocationQuickAdd } from '../contracts/SchoolLocationQuickAdd';
import { AlertTriangle, Save, Users, X } from 'lucide-react';
import { ModalShell } from '../common/ui';
import { CURRENCY_CODES, DEFAULT_CURRENCY } from '../../utils/currency';

const TERMS = ['Due on Receipt', 'Net 15', 'Net 30', 'Net 60'] as const;

const today = () => new Date().toISOString().slice(0, 10);

export const NewCustomerModal: React.FC<{ customer?: any | null }> = ({ customer = null }) => {
  const { isNewCustomerOpen, setIsNewCustomerOpen, triggerShortcutNotice } = useAccounting();
  const [editingId, setEditingId] = useState<number | null>(null);
  const { hasPermission, companies, activeCompany } = useAuth();
  const canWriteCustomers = hasPermission('customers:write');
  const companyCurrency =
    companies.find(c => c.id === activeCompany?.id)?.baseCurrency || DEFAULT_CURRENCY;
  const currencyOptions = Array.from(new Set([companyCurrency, ...CURRENCY_CODES]));

  const [companyName, setCompanyName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [billingAddress, setBillingAddress] = useState('');
  const [terms, setTerms] = useState<string>('Net 30');
  const [notes, setNotes] = useState('');
  const [segments, setSegments] = useState<ApiCustomerSegment[]>([]);
  const [priceLists, setPriceLists] = useState<ApiPriceList[]>([]);
  const [districts, setDistricts] = useState<SchoolDistrictItem[]>([]);
  const [zones, setZones] = useState<SchoolZoneItem[]>([]);
  const [districtId, setDistrictId] = useState<string>('');
  const [zoneId, setZoneId] = useState<string>('');
  const [customerSegmentId, setCustomerSegmentId] = useState<string>('');
  const [priceListId, setPriceListId] = useState<string>('');
  const [creditLimit, setCreditLimit] = useState<number>(0);
  const [doNotContact, setDoNotContact] = useState(false);
  const [isTaxExempt, setIsTaxExempt] = useState(false);
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [openingBalanceDate, setOpeningBalanceDate] = useState(today());
  const [dateJoined, setDateJoined] = useState(today());
  const [currency, setCurrency] = useState(companyCurrency);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Verbal referral capture (optional).
  const [referredByCustomerId, setReferredByCustomerId] = useState<number | null>(null);
  const [referrerSearch, setReferrerSearch] = useState('');
  const [customerOptions, setCustomerOptions] = useState<any[]>([]);
  const [showReferrer, setShowReferrer] = useState(false);

  const reset = () => {
    setCompanyName('');
    setName('');
    setEmail('');
    setPhone('');
    setBillingAddress('');
    setTerms('Net 30');
    setNotes('');
    setCustomerSegmentId('');
    setPriceListId('');
    setDistrictId('');
    setZoneId('');
    setCreditLimit(0);
    setDoNotContact(false);
    setIsTaxExempt(false);
    setOpeningBalance(0);
    setOpeningBalanceDate(today());
    setDateJoined(today());
    setCurrency(companyCurrency);
    setErrorMsg(null);
    setReferredByCustomerId(null);
    setReferrerSearch('');
    setShowReferrer(false);
  };

  useEffect(() => {
    if (isNewCustomerOpen) {
      reset();
      if (customer) {
        setEditingId(Number(customer.id));
        setCompanyName(customer.companyName || customer.name || '');
        setName(customer.name || '');
        setEmail(customer.email || '');
        setPhone(customer.phone || '');
        setBillingAddress(customer.billingAddress || '');
        setTerms(customer.terms || 'Net 30');
        setNotes(customer.notes || '');
        setCreditLimit(Number(customer.creditLimit) || 0);
        setDoNotContact(Boolean(customer.doNotContact));
        setDateJoined(customer.dateJoined || today());
        setCurrency(customer.currencyCode || companyCurrency);
        setCustomerSegmentId(customer.customerSegmentId ? String(customer.customerSegmentId) : '');
        setPriceListId(customer.priceListId ? String(customer.priceListId) : '');
        setDistrictId(customer.districtId ? String(customer.districtId) : '');
        setZoneId(customer.zoneId ? String(customer.zoneId) : '');
      } else {
        setEditingId(null);
      }
      commercialApi
        .listCustomers()
        .then(list => setCustomerOptions(list))
        .catch(() => setCustomerOptions([]));
      Promise.all([
        schoolLocationsApi.listDistricts(false),
        schoolLocationsApi.listZones({ includeInactive: false }),
      ])
        .then(([dList, zList]) => {
          setDistricts(dList);
          setZones(zList);
        })
        .catch(() => {
          setDistricts([]);
          setZones([]);
        });
      Promise.all([
        commercialApi.listCustomerSegments(),
        commercialApi.listPriceLists(),
      ])
        .then(([segList, plList]) => {
          setSegments(segList);
          setPriceLists(plList);
          if (!customer && segList.length > 0) {
            const firstSeg = segList[0];
            setCustomerSegmentId(prev => prev || String(firstSeg.id));
            const matchingPl = plList.find(pl => pl.segmentId === firstSeg.id);
            if (matchingPl) setPriceListId(prev => prev || String(matchingPl.id));
            if (firstSeg.defaultTerms) setTerms(firstSeg.defaultTerms);
          } else if (customer && !customer.customerSegmentId && customer.customerType) {
            const matched = segList.find(
              s => s.code.toLowerCase() === String(customer.customerType).toLowerCase()
            );
            if (matched) setCustomerSegmentId(String(matched.id));
          }
        })
        .catch(() => {
          setSegments([]);
          setPriceLists([]);
        });
    }
    // Reset only when the modal transitions open; values are intentionally cleared.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNewCustomerOpen]);

  const referrerMatches = customerOptions
    .filter(c => {
      if (!referrerSearch.trim()) return true;
      const hay = `${c.companyName || ''} ${c.name || ''} ${(c as any).customerCode || ''}`.toLowerCase();
      return hay.includes(referrerSearch.trim().toLowerCase());
    })
    .slice(0, 8);

  if (!isNewCustomerOpen) return null;

  const selectedSegObj = segments.find(s => String(s.id) === customerSegmentId) || null;
  const isSchoolType =
    (selectedSegObj?.code || (editingId ? customer?.customerType : '') || '').toLowerCase() === 'school';
  const availableZones = zones.filter(z => String(z.districtId) === districtId);
  const canSubmit =
    Boolean(companyName.trim() || name.trim()) &&
    (!isSchoolType || Boolean(districtId && zoneId));

  const close = () => setIsNewCustomerOpen(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyName.trim() && !name.trim()) return;
    if (!canWriteCustomers) {
      setErrorMsg('Your role cannot create customers (customers:write).');
      return;
    }
    if (isSchoolType && (!districtId || !zoneId)) {
      setErrorMsg('District and Zone are both mandatory for school customer records.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    const selectedSeg = segments.find(s => String(s.id) === customerSegmentId) || null;
    try {
      if (editingId) {
        await commercialApi.updateCustomer(editingId, {
          companyName: companyName.trim() || name.trim(),
          name: name.trim() || companyName.trim(),
          email,
          phone,
          billingAddress,
          terms,
          notes,
          creditLimit: creditLimit > 0 ? creditLimit : null,
          do_not_contact: doNotContact,
          currencyCode: currency,
          dateJoined: dateJoined || undefined,
          customerSegmentId: customerSegmentId ? Number(customerSegmentId) : null,
          customerType: selectedSeg?.code || undefined,
          priceListId: priceListId ? Number(priceListId) : null,
          districtId: districtId ? Number(districtId) : null,
          zoneId: zoneId ? Number(zoneId) : null,
        } as any);
        triggerShortcutNotice('Customer updated');
        setIsNewCustomerOpen(false);
        reset();
        return;
      }
      const created = await commercialApi.createCustomer({
        companyName: companyName.trim() || name.trim(),
        name: name.trim() || companyName.trim(),
        email,
        phone,
        billingAddress,
        terms,
        customerType: selectedSeg?.code || undefined,
        customerSegmentId: customerSegmentId ? Number(customerSegmentId) : null,
        priceListId: priceListId ? Number(priceListId) : null,
        districtId: districtId ? Number(districtId) : null,
        zoneId: zoneId ? Number(zoneId) : null,
        notes,
        creditLimit: creditLimit > 0 ? creditLimit : null,
        do_not_contact: doNotContact,
        isTaxExempt,
        openingBalance,
        openingBalanceDate,
        dateJoined: dateJoined || today(),
        currencyCode: currency,
        referredByCustomerId,
      } as any);

      if ((created as any)?.approvalRequired) {
        triggerShortcutNotice((created as any).message || 'Customer requires approval before it is created.');
        setIsNewCustomerOpen(false);
        reset();
        return;
      }
      triggerShortcutNotice(`Customer ${created?.companyName ?? ''} saved to PostgreSQL`);
      setIsNewCustomerOpen(false);
      reset();
    } catch (err: any) {
      const message = err?.message || 'Failed to create the customer';
      setErrorMsg(message);
      triggerShortcutNotice(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open={isNewCustomerOpen}
      onClose={close}
      size="4xl"
      titleId="new-customer-title"
      className="min-[600px]:max-h-[80dvh] min-[600px]:!max-w-[1040px]"
    >
      {/* Header */}
      <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5 min-[600px]:px-[22px] min-[600px]:py-4 dark:border-white/10">
        <div className="flex min-w-0 items-start gap-3">
          <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
            <Users className="h-5 w-5" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <h2 id="new-customer-title" className="text-[19px] min-[600px]:text-[22px] leading-tight tracking-[0.2px]">
              New Customer
            </h2>
            <p className="mt-0.5 text-caption leading-relaxed opacity-80">
              Create a customer record with billing, credit and opening balance details
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={close}
          className="grid h-10 w-10 min-[600px]:h-8 min-[600px]:w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          aria-label="Close"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <form
        id="new-customer-form"
        onSubmit={handleSubmit}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto min-[768px]:flex-row min-[768px]:overflow-hidden"
      >
        {/* Sidebar */}
        <aside className="modal-aside w-full shrink-0 space-y-5 border-b border-slate-200 bg-slate-50/80 p-4 min-[600px]:p-5 dark:border-white/[0.06] dark:bg-white/[0.02] min-[768px]:w-[260px] min-[768px]:overflow-auto min-[768px]:border-b-0 min-[768px]:border-r">
          <div className="border-b border-slate-200 pb-4 dark:border-white/[0.06]">
            <p className="mb-2 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Customer setup
            </p>

            <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
              Customer segment
            </label>
            <select
              value={customerSegmentId}
              onChange={e => {
                const nextId = e.target.value;
                setCustomerSegmentId(nextId);
                const seg = segments.find(s => String(s.id) === nextId);
                if (seg) {
                  if (!editingId && seg.defaultTerms) setTerms(seg.defaultTerms);
                  const matchingPl = priceLists.find(pl => pl.segmentId === seg.id);
                  if (matchingPl) setPriceListId(String(matchingPl.id));
                }
              }}
              className="app-input !py-2"
            >
              {segments.length === 0 ? (
                <option value="">Loading segments…</option>
              ) : (
                segments.map(seg => (
                  <option key={seg.id} value={seg.id}>
                    {seg.name}
                  </option>
                ))
              )}
            </select>

            <label className="mb-1 mt-2.5 block text-caption text-slate-500 dark:text-slate-400">
              Assigned price list
            </label>
            <select
              value={priceListId}
              onChange={e => setPriceListId(e.target.value)}
              className="app-input !py-2"
            >
              <option value="">Auto (match segment)</option>
              {priceLists.map(pl => (
                <option key={pl.id} value={pl.id}>
                  {pl.name}
                </option>
              ))}
            </select>

            <label className="mb-1 mt-2.5 block text-caption text-slate-500 dark:text-slate-400">
              Currency
            </label>
            <select
              value={currency}
              onChange={e => setCurrency(e.target.value)}
              className="app-input !py-2"
            >
              {currencyOptions.map(c => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <label className="mt-3 flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={isTaxExempt}
                onChange={e => setIsTaxExempt(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <span className="text-caption leading-relaxed text-slate-600 dark:text-slate-300">
                Tax-exempt customer
              </span>
            </label>
            <p className="mt-1.5 text-2xs leading-relaxed text-slate-400">
              Tax exemption is honored only while an active, unexpired reseller permit is on file.
            </p>
          </div>

          <div>
            <p className="mb-2 flex items-center gap-1.5 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <AlertTriangle className="h-3 w-3" />
              Credit &amp; opening balance
            </p>

            <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
              Credit limit
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={creditLimit || ''}
              onChange={e => setCreditLimit(Math.max(0, parseFloat(e.target.value) || 0))}
              placeholder="No limit"
              className="app-input app-input-mono !py-2"
            />
            <label className="mt-2 flex items-center gap-2 text-2xs font-medium text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={doNotContact} onChange={e => setDoNotContact(e.target.checked)} className="h-4 w-4 rounded border-slate-300" />
              Do not contact (opt out of reminders)
            </label>

            <label className="mb-1 mt-2.5 block text-caption text-slate-500 dark:text-slate-400">
              Opening balance
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={openingBalance || ''}
              onChange={e => setOpeningBalance(Math.max(0, parseFloat(e.target.value) || 0))}
              placeholder="0.00"
              className="app-input app-input-mono !py-2"
            />

            {openingBalance > 0 && (
              <>
                <label className="mb-1 mt-2.5 block text-caption text-slate-500 dark:text-slate-400">
                  Opening balance date
                </label>
                <input
                  type="date"
                  value={openingBalanceDate}
                  onChange={e => setOpeningBalanceDate(e.target.value)}
                  className="app-input !py-2"
                />
                <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-2xs leading-relaxed text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
                  Posts an opening invoice and journal: Dr AR 1100 / Cr Opening Balance Equity 3900.
                </div>
              </>
            )}
          </div>
        </aside>

        {/* Main details */}
        <section className="min-h-0 min-w-0 flex-1 p-4 min-[600px]:p-5 min-[768px]:overflow-auto">
          <p className="mb-2 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Company details
          </p>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
                Company / school name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={companyName}
                onChange={e => setCompanyName(e.target.value)}
                placeholder="e.g. Acme Aerospace Corporation"
                className="app-input"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
                Primary contact
              </label>
              <input
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="e.g. Sarah Lindqvist"
                className="app-input"
              />
            </div>
          </div>

          <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
                Email
              </label>
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="billing@company.com"
                className="app-input"
              />
            </div>
            <div>
              <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
                Phone
              </label>
              <input
                type="text"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                placeholder="(555) 000-0000"
                className="app-input"
              />
            </div>
          </div>

          {isSchoolType && (
            <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-caption text-slate-500 dark:text-slate-400">
                    District <span className="text-rose-500">*</span>
                  </label>
                  <SchoolLocationQuickAdd
                    mode="district"
                    districts={districts}
                    canWrite={canWriteCustomers}
                    onDistrictCreated={created => {
                      setDistricts(prev =>
                        prev.some(d => d.id === created.id)
                          ? prev
                          : [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
                      );
                      setDistrictId(String(created.id));
                      setZoneId('');
                      triggerShortcutNotice(`District "${created.name}" added`);
                    }}
                    onError={msg => setErrorMsg(msg)}
                  />
                </div>
                <select
                  value={districtId}
                  onChange={e => {
                    const nextDist = e.target.value;
                    setDistrictId(nextDist);
                    // Clear Zone if it no longer belongs to the newly selected District
                    setZoneId(prev =>
                      zones.some(z => String(z.id) === prev && String(z.districtId) === nextDist)
                        ? prev
                        : ''
                    );
                  }}
                  className="app-input"
                  required
                >
                  <option value="">Select district…</option>
                  {districts.map(d => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-caption text-slate-500 dark:text-slate-400">
                    Zone <span className="text-rose-500">*</span>
                  </label>
                  <SchoolLocationQuickAdd
                    mode="zone"
                    selectedDistrictId={districtId}
                    districts={districts}
                    canWrite={canWriteCustomers}
                    onZoneCreated={created => {
                      setZones(prev =>
                        prev.some(z => z.id === created.id)
                          ? prev
                          : [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
                      );
                      setDistrictId(String(created.districtId));
                      setZoneId(String(created.id));
                      triggerShortcutNotice(`Zone "${created.name}" added`);
                    }}
                    onError={msg => setErrorMsg(msg)}
                  />
                </div>
                <select
                  value={zoneId}
                  onChange={e => setZoneId(e.target.value)}
                  disabled={!districtId}
                  className="app-input"
                  required
                >
                  <option value="">{districtId ? 'Select zone…' : 'Select district first'}</option>
                  {availableZones.map(z => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </select>
                {districts.length === 0 && !canWriteCustomers && (
                  <p className="mt-1.5 text-2xs text-amber-700 dark:text-amber-300">
                    Ask an authorised user to add Districts &amp; Zones first.
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
                Payment terms
              </label>
              <select
                value={terms}
                onChange={e => setTerms(e.target.value)}
                className="app-input"
              >
                {Array.from(new Set([...TERMS, terms].filter(Boolean))).map(t => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-customer-date-joined" className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
                Date Joined
              </label>
              <input
                id="new-customer-date-joined"
                type="date"
                value={dateJoined}
                onChange={e => setDateJoined(e.target.value)}
                className="app-input font-mono"
              />
            </div>
          </div>

          <div className="mt-3.5">
            <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
              Billing address
            </label>
            <textarea
              value={billingAddress}
              onChange={e => setBillingAddress(e.target.value)}
              rows={2}
              placeholder="Street, City, State, ZIP"
              className="app-input resize-none"
            />
          </div>

          <div className="mt-3.5">
            <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
              Notes
            </label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={3}
              placeholder="Customer specifics, tax exemption certificate info, delivery instructions…"
              className="app-input resize-none"
            />
          </div>

          <div className="mt-3.5">
            <label className="mb-1 block text-caption text-slate-500 dark:text-slate-400">
              Referred By <span className="text-slate-400">(Existing Customer)</span>
            </label>
            <div className="relative">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={referrerSearch}
                  onChange={e => {
                    setReferrerSearch(e.target.value);
                    setShowReferrer(true);
                    if (referredByCustomerId != null) setReferredByCustomerId(null);
                  }}
                  onFocus={() => setShowReferrer(true)}
                  placeholder="Search by name or customer code (optional)"
                  className="app-input"
                />
                {referredByCustomerId != null && (
                  <button
                    type="button"
                    onClick={() => {
                      setReferredByCustomerId(null);
                      setReferrerSearch('');
                      setShowReferrer(false);
                    }}
                    className="btn btn-secondary !px-2 !py-2"
                    aria-label="Clear referrer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {showReferrer && (
                <div className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg dark:border-white/10 dark:bg-slate-800">
                  {referrerMatches.length === 0 ? (
                    <div className="px-2 py-2 text-caption text-slate-400">No customers found</div>
                  ) : (
                    referrerMatches.map(c => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setReferredByCustomerId(c.id);
                          setReferrerSearch(c.companyName || c.name);
                          setShowReferrer(false);
                        }}
                        className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-body hover:bg-slate-100 dark:hover:bg-white/5 ${
                          referredByCustomerId === c.id ? 'bg-brand-50 dark:bg-brand-500/10' : ''
                        }`}
                      >
                        <span className="truncate text-slate-700 dark:text-slate-200">{c.companyName || c.name}</span>
                        <span className="ml-2 shrink-0 font-mono text-2xs text-slate-400">
                          {(c as any).customerCode || `#${c.id}`}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            <p className="mt-1.5 text-2xs leading-relaxed text-slate-400">
              Optional verbal referral. Recorded as acquisition method <span className="font-semibold">verbal</span> and
              attributed to the selected existing customer.
            </p>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="truncate text-body font-semibold text-slate-800 dark:text-slate-100">
                  {companyName.trim() || name.trim() || 'New customer'}
                </div>
                <div className="mt-0.5 truncate text-caption text-slate-500 dark:text-slate-400">
                  {name.trim() || 'No primary contact'} ·{' '}
                  {segments.find(s => String(s.id) === customerSegmentId)?.name || 'Segment pending'} · {terms}
                </div>
              </div>
              <span className="shrink-0 rounded-md bg-slate-200/70 px-2 py-0.5 font-mono text-2xs font-semibold uppercase tracking-wide text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
                CUST-###### auto
              </span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 border-t border-slate-200 pt-3 text-caption dark:border-white/[0.06]">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Currency</span>
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                  {currency}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Credit limit</span>
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                  {creditLimit > 0 ? creditLimit.toFixed(2) : 'No limit'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Opening balance</span>
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                  {openingBalance > 0 ? openingBalance.toFixed(2) : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Tax status</span>
                <span
                  className={`font-semibold ${
                    isTaxExempt
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {isTaxExempt ? 'Exempt (permit required)' : 'Taxable'}
                </span>
              </div>
            </div>
          </div>
        </section>
      </form>

      {errorMsg && (
        <div className="border-t border-rose-200 bg-rose-50 px-5 py-2 text-caption text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
          {errorMsg}
        </div>
      )}

      {/* Footer */}
      <footer className="modal-foot flex flex-col gap-3 border-t border-slate-200 px-4 py-3.5 min-[600px]:flex-row min-[600px]:flex-wrap min-[600px]:items-center min-[600px]:justify-between min-[600px]:px-[22px] dark:border-white/10">
        <span className="modal-status">
          {canWriteCustomers
            ? 'Customer code is assigned automatically on save.'
            : 'Your role cannot create customers (customers:write).'}
        </span>
        <div className="flex w-full items-center gap-2.5 min-[600px]:w-auto">
          <button type="button" onClick={close} className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial">
            Cancel
          </button>
          <button
            type="submit"
            form="new-customer-form"
            disabled={!canSubmit || !canWriteCustomers || submitting}
            className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
          >
            <Save className="h-3.5 w-3.5" />
            {submitting ? 'Saving…' : 'Save Customer'}
          </button>
        </div>
      </footer>
    </ModalShell>
  );
};
