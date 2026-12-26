import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2, Pencil, User, Mail, Phone, Star } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { requestJson } from '../../services/http';
import {
  EmptyState,
  FormField,
  InlineAlert,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Panel,
  StatusBadge,
} from '../common/ui';
import { Avatar, appDialog } from '../../design-system';

interface Contact {
  id: number;
  contactName: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
  languagePref?: string | null;
  notifyTransactional?: boolean;
  notifyFinancial?: boolean;
  notifyProduction?: boolean;
  notifyMarketing?: boolean;
  isVerified?: boolean;
  verifiedAt?: string | null;
  preferredChannel?: 'whatsapp' | 'sms' | 'email' | null;
  contactCategory?: 'general' | 'billing' | 'production' | 'executive' | 'procurement' | 'marketing';
  phoneVerified?: boolean;
  emailVerified?: boolean;
  isActive?: boolean;
}

interface CustomerContactsTabProps {
  customerId: number;
}

const BLANK = {
  contactName: '',
  role: '',
  email: '',
  phone: '',
  isPrimary: false,
  languagePref: 'en',
  preferredChannel: '' as '' | 'whatsapp' | 'sms' | 'email',
  contactCategory: 'general' as 'general' | 'billing' | 'production' | 'executive' | 'procurement' | 'marketing',
  notifyTransactional: true,
  notifyFinancial: false,
  notifyProduction: true,
  notifyMarketing: false,
  isVerified: false,
  phoneVerified: false,
  emailVerified: false,
  isActive: true,
};

export const CustomerContactsTab: React.FC<CustomerContactsTabProps> = ({ customerId }) => {
  const { triggerShortcutNotice } = useAccounting();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(BLANK);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await requestJson<{ contacts: Contact[] }>(
        `/api/customers/${customerId}/contacts`
      );
      setContacts(res.contacts || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load contacts');
    }
  }, [customerId]);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => {
    setEditingId(null);
    setForm(BLANK);
    setError(null);
    setShowForm(true);
  };

  const openEdit = (contact: Contact) => {
    setEditingId(contact.id);
    setForm({
      contactName: contact.contactName,
      role: contact.role || '',
      email: contact.email || '',
      phone: contact.phone || '',
      isPrimary: contact.isPrimary,
      languagePref: contact.languagePref || 'en',
      preferredChannel: contact.preferredChannel || '',
      contactCategory: contact.contactCategory || 'general',
      notifyTransactional: contact.notifyTransactional !== false,
      notifyFinancial: Boolean(contact.notifyFinancial),
      notifyProduction: contact.notifyProduction !== false,
      notifyMarketing: Boolean(contact.notifyMarketing),
      isVerified: Boolean(contact.isVerified),
      phoneVerified: Boolean(contact.phoneVerified),
      emailVerified: Boolean(contact.emailVerified),
      isActive: contact.isActive !== false,
    });
    setError(null);
    setShowForm(true);
  };

  const submit = async () => {
    if (!form.contactName.trim()) {
      setError('Contact name is required');
      return;
    }
    setBusy(true);
    setError(null);
    const payload = {
      ...form,
      preferredChannel: form.preferredChannel || null,
    };
    try {
      if (editingId) {
        await requestJson(`/api/customers/${customerId}/contacts/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        triggerShortcutNotice?.('Contact updated');
      } else {
        await requestJson(`/api/customers/${customerId}/contacts`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        triggerShortcutNotice?.('Contact added');
      }
      setShowForm(false);
      setEditingId(null);
      setForm(BLANK);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to save contact');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (contact: Contact) => {
    const confirmed = await appDialog.confirm({
      title: 'Delete Contact',
      message: `Delete contact "${contact.contactName}"?`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await requestJson(`/api/customers/${customerId}/contacts/${contact.id}`, {
        method: 'DELETE',
      });
      triggerShortcutNotice?.('Contact deleted');
      await load();
    } catch (err: any) {
      triggerShortcutNotice?.(err?.message || 'Failed to delete contact', 'error');
    }
  };

  return (
    <Panel
      title="Contacts"
      description="Route invoices, production updates, and marketing only to authorized contacts."
      icon={<User className="h-4 w-4 text-brand-600" />}
      actions={
        <button type="button" onClick={openCreate} className="btn btn-secondary py-1.5 text-xs">
          <Plus className="h-3.5 w-3.5" />
          Add contact
        </button>
      }
    >
      <div className="space-y-3">
        {contacts.length === 0 ? (
          <EmptyState
            title="No contacts yet"
            description="Add a contact person so statements and follow-ups reach the right person."
            icon={<User className="h-6 w-6" />}
            action={
              <button type="button" onClick={openCreate} className="btn btn-primary">
                <Plus className="h-4 w-4" />
                Add contact
              </button>
            }
          />
        ) : (
          <ul className="space-y-2">
            {contacts.map(contact => (
              <li
                key={contact.id}
                className="surface surface-hover flex flex-wrap items-start justify-between gap-3 p-3.5"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <Avatar
                    name={contact.contactName}
                    size={40}
                    shape="circle"
                    status={contact.isActive === false ? 'offline' : 'online'}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        {contact.contactName}
                      </span>
                      {contact.isActive === false && (
                        <StatusBadge tone="danger">Inactive</StatusBadge>
                      )}
                      {contact.isPrimary && (
                        <StatusBadge tone="success">
                          <Star className="h-3 w-3" />
                          Primary
                        </StatusBadge>
                      )}
                      {contact.contactCategory && contact.contactCategory !== 'general' && (
                        <StatusBadge tone="neutral">{contact.contactCategory}</StatusBadge>
                      )}
                      {contact.preferredChannel && (
                        <StatusBadge tone="info">Prefers {contact.preferredChannel}</StatusBadge>
                      )}
                      {contact.isVerified && (
                        <StatusBadge tone="info">Verified</StatusBadge>
                      )}
                      {contact.languagePref && contact.languagePref !== 'en' && (
                        <StatusBadge tone="neutral">{contact.languagePref.toUpperCase()}</StatusBadge>
                      )}
                    </div>
                    {contact.role && (
                      <div className="mt-0.5 text-caption text-slate-500 dark:text-slate-400">
                        {contact.role}
                      </div>
                    )}
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-2xs text-slate-500 dark:text-slate-400">
                      {contact.email && (
                        <span className="inline-flex items-center gap-1">
                          <Mail className="h-3 w-3" />
                          {contact.email}
                          {contact.emailVerified && (
                            <span className="font-semibold text-emerald-600 dark:text-emerald-400">(verified)</span>
                          )}
                        </span>
                      )}
                      {contact.phone && (
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                          <Phone className="h-3 w-3" />
                          {contact.phone}
                          {contact.phoneVerified && (
                            <span className="font-sans font-semibold text-emerald-600 dark:text-emerald-400">(verified)</span>
                          )}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {contact.notifyFinancial && (
                        <StatusBadge tone="info">Financial / Invoices</StatusBadge>
                      )}
                      {contact.notifyTransactional !== false && (
                        <StatusBadge tone="neutral">Transactional</StatusBadge>
                      )}
                      {contact.notifyProduction !== false && (
                        <StatusBadge tone="neutral">Production</StatusBadge>
                      )}
                      {contact.notifyMarketing && (
                        <StatusBadge tone="warning">Marketing</StatusBadge>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEdit(contact)}
                    title="Edit contact"
                    className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-white/[0.06] dark:hover:text-brand-300"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(contact)}
                    title="Delete contact"
                    className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {showForm && (
        <ModalShell open onClose={() => setShowForm(false)} size="md" titleId="contact-form-title">
          <ModalHeader
            title={editingId ? 'Edit contact' : 'Add contact'}
            subtitle="Define role-based communication permissions and verification."
            icon={<User className="h-4 w-4" />}
            tone="brand"
            onClose={() => setShowForm(false)}
          />
          <div className="space-y-4 overflow-y-auto p-5">
            <FormField label="Contact name" required>
              <input
                value={form.contactName}
                onChange={e => setForm({ ...form, contactName: e.target.value })}
                className="app-input"
                placeholder="e.g. Jane Banda"
              />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Role">
                <input
                  value={form.role}
                  onChange={e => setForm({ ...form, role: e.target.value })}
                  className="app-input"
                  placeholder="e.g. Bursar / Principal / Procurement"
                />
              </FormField>
              <FormField label="Language preference">
                <select
                  value={form.languagePref}
                  onChange={e => setForm({ ...form, languagePref: e.target.value })}
                  className="app-input"
                >
                  <option value="en">English (en)</option>
                  <option value="ny">Chichewa (ny)</option>
                  <option value="sw">Swahili (sw)</option>
                  <option value="fr">French (fr)</option>
                </select>
              </FormField>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Email">
                <input
                  type="email"
                  value={form.email}
                  onChange={e => setForm({ ...form, email: e.target.value })}
                  className="app-input"
                  placeholder="name@company.com"
                />
              </FormField>
              <FormField label="Phone">
                <input
                  value={form.phone}
                  onChange={e => setForm({ ...form, phone: e.target.value })}
                  className="app-input app-input-mono"
                  placeholder="+265…"
                />
              </FormField>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Preferred channel">
                <select
                  value={form.preferredChannel}
                  onChange={e =>
                    setForm({
                      ...form,
                      preferredChannel: e.target.value as '' | 'whatsapp' | 'sms' | 'email',
                    })
                  }
                  className="app-input"
                >
                  <option value="">Default (company policy)</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                  <option value="email">Email</option>
                </select>
              </FormField>
              <FormField label="Contact category">
                <select
                  value={form.contactCategory}
                  onChange={e =>
                    setForm({
                      ...form,
                      contactCategory: e.target.value as typeof form.contactCategory,
                    })
                  }
                  className="app-input"
                >
                  <option value="general">General</option>
                  <option value="billing">Billing / Accounts</option>
                  <option value="production">Production</option>
                  <option value="executive">Executive</option>
                  <option value="procurement">Procurement</option>
                  <option value="marketing">Marketing</option>
                </select>
              </FormField>
            </div>
            <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
              <div className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                Authorized communication categories
              </div>
              <div className="grid gap-2 sm:grid-cols-2 text-xs text-slate-700 dark:text-slate-300">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.notifyFinancial}
                    onChange={e => setForm({ ...form, notifyFinancial: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  Financial (invoices, statements, receipts)
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.notifyTransactional}
                    onChange={e => setForm({ ...form, notifyTransactional: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  Transactional (quotes, orders, delivery)
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.notifyProduction}
                    onChange={e => setForm({ ...form, notifyProduction: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  Production updates &amp; collection
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.notifyMarketing}
                    onChange={e => setForm({ ...form, notifyMarketing: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  Marketing &amp; promotions
                </label>
              </div>
            </div>
            <div className="flex flex-wrap gap-4">
              <label className="flex cursor-pointer items-center gap-2 text-body text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={form.isPrimary}
                  onChange={e => setForm({ ...form, isPrimary: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                Primary contact
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-body text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={e => setForm({ ...form, isActive: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                Active contact
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-body text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={form.isVerified}
                  onChange={e => setForm({ ...form, isVerified: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                Contact verified
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-body text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={form.phoneVerified}
                  onChange={e => setForm({ ...form, phoneVerified: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                Phone verified
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-body text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={form.emailVerified}
                  onChange={e => setForm({ ...form, emailVerified: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                Email verified
              </label>
            </div>
            {error && <InlineAlert tone="error">{error}</InlineAlert>}
          </div>
          <ModalFooter
            onCancel={() => setShowForm(false)}
            onSubmit={submit}
            submitLabel={editingId ? 'Update contact' : 'Add contact'}
            submitIcon={<Plus className="h-4 w-4" />}
            busy={busy}
          />
        </ModalShell>
      )}
    </Panel>
  );
};