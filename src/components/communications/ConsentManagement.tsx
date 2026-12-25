import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Shield, Plus, CheckCircle2, XCircle, Mail, MessageSquare, Smartphone, UserCheck } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { requestJson } from '../../services/http';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import {
  Button,
  EmptyState,
  FormField,
  InlineAlert,
  LoadingState,
  PageHeader,
  PageShell,
  Panel,
  StatusBadge,
} from '../common/ui';

interface Consent {
  id: number;
  customerId: number;
  channel: string;
  consentType: string;
  status: string;
  source?: string | null;
  evidenceNote?: string | null;
  withdrawnAt?: string | null;
  createdAt: string;
}

interface CustomerLite {
  id: number;
  companyName?: string;
  name?: string;
}

const CHANNEL_ICON: Record<string, React.ElementType> = {
  email: Mail,
  sms: Smartphone,
  whatsapp: MessageSquare,
};

export const ConsentManagement: React.FC = () => {
  const { triggerShortcutNotice } = useAccounting();
  const { activeCompany } = useAuth();
  const initialCache = useMemo(
    () =>
      getViewCache<{ consents: Consent[]; customers: CustomerLite[] }>(
        'consents:list',
        activeCompany?.id
      ),
    [activeCompany?.id]
  );
  const [consents, setConsents] = useState<Consent[]>(() => initialCache?.consents ?? []);
  const [customers, setCustomers] = useState<CustomerLite[]>(() => initialCache?.customers ?? []);
  const [loading, setLoading] = useState(() => !initialCache);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    customerId: '',
    channel: 'whatsapp',
    consentType: 'marketing',
    status: 'granted',
    source: 'in_person',
    evidenceNote: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!getViewCache('consents:list', activeCompany?.id)) {
      setLoading(true);
    }
    try {
      const [c, cust] = await Promise.all([
        requestJson<{ consents: Consent[] }>('/api/communications/consents'),
        requestJson<{ customers?: CustomerLite[] } | CustomerLite[]>('/api/customers'),
      ]);
      const nextConsents = c.consents || [];
      const nextCustomers = Array.isArray(cust) ? cust : cust.customers || [];
      setConsents(nextConsents);
      setCustomers(nextCustomers);
      setViewCache('consents:list', { consents: nextConsents, customers: nextCustomers }, activeCompany?.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to load consents');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const custName = (id: number) => {
    const c = customers.find(x => String(x.id) === String(id));
    return c?.companyName || c?.name || `Customer #${id}`;
  };

  const submit = async () => {
    if (!form.customerId) {
      setError('Select a customer');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await requestJson('/api/communications/consents', {
        method: 'POST',
        body: JSON.stringify({ ...form, customerId: Number(form.customerId) }),
      });
      triggerShortcutNotice?.('Consent recorded');
      setShowForm(false);
      setForm({ customerId: '', channel: 'whatsapp', consentType: 'marketing', status: 'granted', source: 'in_person', evidenceNote: '' });
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to record consent');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (c: Consent) => {
    const nextStatus = c.status === 'granted' ? 'withdrawn' : 'granted';
    setBusy(true);
    setError(null);
    try {
      await requestJson('/api/communications/consents', {
        method: 'POST',
        body: JSON.stringify({
          customerId: c.customerId,
          channel: c.channel,
          consentType: c.consentType,
          status: nextStatus,
          source: 'manual_update',
          evidenceNote: nextStatus === 'withdrawn' ? 'Withdrawn via Consent Management' : 'Re-granted via Consent Management',
        }),
      });
      triggerShortcutNotice?.(`Consent ${nextStatus}`);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to update consent');
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Consent Management"
        subtitle="Channel-specific consent. Withdrawn consent blocks marketing sends automatically."
        icon={<UserCheck className="h-4 w-4" strokeWidth={1.75} />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setError(null);
              setShowForm(v => !v);
            }}
            icon={<Plus className="h-3.5 w-3.5" strokeWidth={1.75} />}
          >
            Add Consent
          </Button>
        }
      />
      <Panel>
      <div className="space-y-4">
        {error && (
          <InlineAlert tone="error" onDismiss={() => setError(null)}>
            {error}
          </InlineAlert>
        )}

        {showForm && (
          <div className="surface space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <FormField label="Customer" required>
                <select
                  value={form.customerId}
                  onChange={e => setForm({ ...form, customerId: e.target.value })}
                  className="app-input"
                >
                  <option value="">Select customer</option>
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.companyName || c.name || `Customer #${c.id}`}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Channel">
                <select
                  value={form.channel}
                  onChange={e => setForm({ ...form, channel: e.target.value })}
                  className="app-input"
                >
                  <option value="email">Email</option>
                  <option value="sms">SMS</option>
                  <option value="whatsapp">WhatsApp</option>
                </select>
              </FormField>
              <FormField label="Consent type">
                <select
                  value={form.consentType}
                  onChange={e => setForm({ ...form, consentType: e.target.value })}
                  className="app-input"
                >
                  <option value="marketing">Marketing</option>
                  <option value="transactional">Transactional</option>
                  <option value="both">Both</option>
                </select>
              </FormField>
              <FormField label="Status">
                <select
                  value={form.status}
                  onChange={e => setForm({ ...form, status: e.target.value })}
                  className="app-input"
                >
                  <option value="granted">Granted</option>
                  <option value="withdrawn">Withdrawn</option>
                </select>
              </FormField>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Source">
                <input
                  value={form.source}
                  onChange={e => setForm({ ...form, source: e.target.value })}
                  className="app-input"
                  placeholder="e.g. web_form, signed_order, whatsapp_opt_in"
                />
              </FormField>
              <FormField label="Evidence / audit note">
                <input
                  value={form.evidenceNote}
                  onChange={e => setForm({ ...form, evidenceNote: e.target.value })}
                  className="app-input"
                  placeholder="Optional reference for consent or withdrawal"
                />
              </FormField>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={submit} disabled={busy} className="btn btn-primary">
                <Plus className="h-4 w-4" />
                {busy ? 'Saving…' : 'Save consent'}
              </button>
            </div>
          </div>
        )}

        <ContentReveal
          loading={loading && consents.length === 0}
          fallback={<LoadingState label="Loading consents..." rows={4} />}
          revealKey="consents-list"
        >
        {consents.length === 0 ? (
          <EmptyState
            title="No consents recorded"
            description="Record consent before sending marketing messages on any channel."
            icon={<Shield className="h-6 w-6" />}
          />
        ) : (
          <ul className="space-y-2">
            {consents.map(c => {
              const Icon = CHANNEL_ICON[c.channel] || Mail;
              const granted = c.status === 'granted';
              return (
                <li
                  key={c.id}
                  className="surface surface-hover flex flex-wrap items-center justify-between gap-3 p-3.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-white/[0.05] dark:text-slate-400">
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {custName(c.customerId)}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <StatusBadge tone="neutral">{c.channel}</StatusBadge>
                        <StatusBadge tone="info">{c.consentType}</StatusBadge>
                        {c.source && (
                          <span className="text-2xs text-slate-400">Source: {c.source}</span>
                        )}
                        {c.evidenceNote && (
                          <span className="text-2xs text-slate-500">· {c.evidenceNote}</span>
                        )}
                        {c.withdrawnAt && (
                          <span className="text-2xs text-rose-500">
                            Withdrawn {new Date(c.withdrawnAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {granted ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                        <StatusBadge tone="success">Granted</StatusBadge>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-4 w-4 text-rose-500" />
                        <StatusBadge tone="danger">Withdrawn</StatusBadge>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void toggleStatus(c)}
                      className="btn btn-secondary px-2 py-1 text-2xs"
                    >
                      {granted ? 'Withdraw' : 'Re-grant'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        </ContentReveal>
      </div>
      </Panel>
    </PageShell>
  );
};