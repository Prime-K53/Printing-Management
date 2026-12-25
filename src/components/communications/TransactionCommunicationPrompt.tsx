import React, { useEffect, useState } from 'react';
import { CalendarClock, Send, Sparkles, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { commsApi, ResolvedRecipientContact } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import {
  FormField,
  InlineAlert,
  ModalFooter,
  ModalHeader,
  ModalShell,
  StatusBadge,
} from '../common/ui';

export interface TransactionCommunicationPromptProps {
  open: boolean;
  onClose: () => void;
  transactionType:
    | 'quotation'
    | 'invoice'
    | 'customer_advance'
    | 'customer_payment'
    | 'credit_memo'
    | 'sales_order'
    | 'delivery_note'
    | 'customer_statement'
    | 'production_job'
    | 'job_completion';
  entityId: number;
  customerId: number;
  docNumber: string;
  amount?: string | number | null;
  dueDate?: string | null;
  status?: string | null;
}

const DISALLOWED = new Set(['supplier_bill', 'bill', 'general_journal', 'journal_entry']);

export const TransactionCommunicationPrompt: React.FC<TransactionCommunicationPromptProps> = ({
  open,
  onClose,
  transactionType,
  entityId,
  customerId,
  docNumber,
  amount,
  dueDate,
  status,
}) => {
  const { triggerShortcutNotice } = useAccounting();
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [label, setLabel] = useState('Send communication');
  const [category, setCategory] = useState<'transactional' | 'operational'>('transactional');
  const [purpose, setPurpose] = useState('general');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [alreadySent, setAlreadySent] = useState<{ id: number; status: string; channel: string; sent_at: string | null } | null>(null);
  const [contacts, setContacts] = useState<ResolvedRecipientContact[]>([]);

  const [channel, setChannel] = useState<'email' | 'whatsapp' | 'sms'>('email');
  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [recipient, setRecipient] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  const [tone, setTone] = useState('professional');
  const [aiMeta, setAiMeta] = useState<{ aiGenerated: boolean; ref: string | null; warnings: string[] }>({
    aiGenerated: false,
    ref: null,
    warnings: [],
  });

  useEffect(() => {
    if (!open || !entityId || !customerId || DISALLOWED.has(transactionType)) return;
    let active = true;
    setLoading(true);
    setError(null);
    setAiMeta({ aiGenerated: false, ref: null, warnings: [] });
    commsApi
      .prepareTransactionComm({
        transactionType,
        entityId,
        customerId,
        docNumber,
        amount,
        dueDate,
        status,
      })
      .then(prep => {
        if (!active) return;
        setLabel(prep.label);
        setCategory(prep.category);
        setPurpose(prep.purpose);
        setIdempotencyKey(prep.idempotencyKey);
        setTemplateId(prep.templateId);
        setAlreadySent(prep.alreadySent);
        setSubject(prep.subject);
        setBody(prep.body);
        const list = prep.recipientInfo.contacts || [];
        setContacts(list);
        const preferred = (prep.recipientInfo.preferredChannel || 'email') as 'email' | 'whatsapp' | 'sms';
        const ch = ['email', 'whatsapp', 'sms'].includes(preferred) ? preferred : 'email';
        setChannel(ch);
        const eligible = list.find(c => c.eligibleForCategory && (ch === 'email' ? c.email : c.phone)) || list[0];
        if (eligible) {
          setSelectedContactId(eligible.contactId != null ? String(eligible.contactId) : 'primary');
          setRecipient(ch === 'email' ? eligible.email || eligible.phone || '' : eligible.phone || eligible.email || '');
        }
      })
      .catch(err => {
        if (active) setError(err?.message || 'Unable to prepare communication');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, transactionType, entityId, customerId, docNumber, amount, dueDate, status]);

  if (!open || DISALLOWED.has(transactionType)) return null;

  const handleContactChange = (value: string) => {
    setSelectedContactId(value);
    const c = contacts.find(x => (x.contactId != null ? String(x.contactId) : 'primary') === value);
    if (c) {
      setRecipient(channel === 'email' ? c.email || '' : c.phone || '');
    }
  };

  const handleChannelChange = (next: 'email' | 'whatsapp' | 'sms') => {
    setChannel(next);
    const c = contacts.find(x => (x.contactId != null ? String(x.contactId) : 'primary') === selectedContactId) || contacts[0];
    if (c) {
      setRecipient(next === 'email' ? c.email || '' : c.phone || '');
    }
  };

  const handleAiDraft = async () => {
    setAiBusy(true);
    setError(null);
    try {
      const scenarioMap: Record<string, string> = {
        invoice: 'invoice_email',
        quotation: 'quotation_follow_up',
        production_job: 'production_complete',
        job_completion: 'production_complete',
        customer_payment: 'payment_reminder',
      };
      const draft = await commsApi.aiDraft({
        scenario: scenarioMap[transactionType] || 'general_follow_up',
        tone,
        channel,
        customerId,
        relatedEntityType: transactionType,
        relatedEntityId: entityId,
      });
      setSubject(draft.subject);
      setBody(draft.body);
      setAiMeta({ aiGenerated: true, ref: draft.traceRef, warnings: draft.warnings || [] });
    } catch (err: any) {
      setError(err?.message || 'Unable to generate AI draft');
    } finally {
      setAiBusy(false);
    }
  };

  const handleSend = async () => {
    if (!recipient.trim() || !body.trim()) {
      setError('Recipient and message body are required');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const c = contacts.find(x => (x.contactId != null ? String(x.contactId) : 'primary') === selectedContactId);
      const res = await commsApi.send({
        channel,
        recipient: recipient.trim(),
        subject: channel === 'email' ? subject.trim() || null : null,
        body: body.trim(),
        category,
        purpose,
        customerId,
        contactId: c?.contactId ?? null,
        relatedEntityType: transactionType,
        relatedEntityId: entityId,
        templateId,
        scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : null,
        idempotencyKey: idempotencyKey || null,
        aiGenerated: aiMeta.aiGenerated,
        aiRequestRef: aiMeta.ref,
      });
      triggerShortcutNotice?.(
        res.message.status === 'failed'
          ? `Message blocked/failed (${res.message.error || 'provider unavailable'}) — transaction remains saved.`
          : scheduledFor
          ? `Message scheduled in Communication Engine (#${res.message.id})`
          : `Message recorded as ${res.message.status} (#${res.message.id})`,
        res.message.status === 'failed' ? 'error' : 'success'
      );
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to queue communication (your transaction remains saved).');
    } finally {
      setSending(false);
    }
  };

  return (
    <ModalShell open onClose={onClose} size="lg" titleId="txn-comm-prompt-title">
      <ModalHeader
        title={`${label} — ${docNumber}`}
        subtitle="Your transaction is saved. Sending is optional and never affects the saved record."
        icon={<Send className="h-4 w-4" />}
        onClose={onClose}
      />
      <div className="space-y-4 overflow-y-auto p-5">
        {loading ? (
          <div className="py-8 text-center text-xs text-slate-500">Preparing contacts and template…</div>
        ) : (
          <>
            {alreadySent && (
              <InlineAlert tone="warning">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Already recorded on {alreadySent.channel} (status: <strong>{alreadySent.status}</strong>, id #{alreadySent.id}). Duplicate sends are prevented automatically.
                </span>
              </InlineAlert>
            )}
            {aiMeta.warnings.length > 0 && (
              <InlineAlert tone="info">
                {aiMeta.warnings.join(' ')}
              </InlineAlert>
            )}
            {error && (
              <InlineAlert tone="error" onDismiss={() => setError(null)}>
                {error}
              </InlineAlert>
            )}

            <div className="grid gap-3 sm:grid-cols-3">
              <FormField label="Channel">
                <select
                  value={channel}
                  onChange={e => handleChannelChange(e.target.value as 'email' | 'whatsapp' | 'sms')}
                  className="app-input"
                >
                  <option value="email">Email</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                </select>
              </FormField>
              <FormField label="Authorized contact">
                <select
                  value={selectedContactId}
                  onChange={e => handleContactChange(e.target.value)}
                  className="app-input"
                >
                  {contacts.length === 0 && <option value="">Enter manually</option>}
                  {contacts.map(c => (
                    <option
                      key={c.contactId ?? 'primary'}
                      value={c.contactId != null ? String(c.contactId) : 'primary'}
                      disabled={!c.eligibleForCategory}
                    >
                      {c.name}
                      {c.role ? ` (${c.role})` : ''}
                      {!c.eligibleForCategory ? ' — not authorized' : ''}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Recipient" required>
                <input
                  value={recipient}
                  onChange={e => setRecipient(e.target.value)}
                  className="app-input"
                  placeholder={channel === 'email' ? 'billing@customer.com' : '+265…'}
                />
              </FormField>
            </div>

            {channel === 'email' && (
              <FormField label="Subject">
                <input
                  value={subject}
                  onChange={e => setSubject(e.target.value)}
                  className="app-input"
                />
              </FormField>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Message preview &amp; edit
              </span>
              <div className="flex items-center gap-2">
                <select
                  value={tone}
                  onChange={e => setTone(e.target.value)}
                  className="app-input w-auto py-1 text-2xs"
                  aria-label="Draft tone"
                >
                  <option value="professional">Professional</option>
                  <option value="friendly">Friendly</option>
                  <option value="formal">Formal</option>
                  <option value="concise">Concise</option>
                  <option value="apologetic">Apologetic</option>
                  <option value="persuasive">Persuasive</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleAiDraft()}
                  disabled={aiBusy}
                  className="btn btn-secondary py-1 text-xs"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {aiBusy ? 'Drafting…' : 'AI Draft'}
                </button>
              </div>
            </div>

            <textarea
              rows={5}
              value={body}
              onChange={e => setBody(e.target.value)}
              className="app-input"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <FormField label="Schedule for later (optional)">
                <div className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 text-slate-400" />
                  <input
                    type="datetime-local"
                    value={scheduledFor}
                    onChange={e => setScheduledFor(e.target.value)}
                    className="app-input w-auto text-xs"
                  />
                </div>
              </FormField>
              <div className="flex items-center gap-2">
                <StatusBadge tone="neutral">{category}</StatusBadge>
                {contacts.some(c => !c.eligibleForCategory) && (
                  <span className="inline-flex items-center gap-1 text-2xs text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-3 w-3" /> Restricted contacts filtered
                  </span>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      <ModalFooter
        onCancel={onClose}
        onSubmit={handleSend}
        submitLabel={scheduledFor ? 'Schedule send' : 'Send now'}
        submitIcon={<Send className="h-4 w-4" />}
        busy={sending || loading}
      />
    </ModalShell>
  );
};
