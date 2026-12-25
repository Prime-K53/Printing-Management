import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Send,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  commsApi,
  type CompanyCommunicationPolicy,
  type DeviceHandoffPrepareResponse,
  type ResolvedRecipientContact,
} from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import {
  detectDevicePlatform,
  estimateSmsSegments,
  formatMessageStatusLabel,
  performFallbackCopy,
  type FallbackCopyKind,
} from '../../shared/deviceMessaging';
import {
  FormField,
  InlineAlert,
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
  onDownloadPdf?: () => Promise<File | void>;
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
  onDownloadPdf,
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
  const [policy, setPolicy] = useState<CompanyCommunicationPolicy | null>(null);

  const [channel, setChannel] = useState<'email' | 'whatsapp' | 'sms'>('whatsapp');
  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [recipient, setRecipient] = useState('');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [showSchedule, setShowSchedule] = useState(false);
  const [scheduledFor, setScheduledFor] = useState('');
  const [tone, setTone] = useState('professional');
  const [aiMeta, setAiMeta] = useState<{ aiGenerated: boolean; ref: string | null; warnings: string[] }>({
    aiGenerated: false,
    ref: null,
    warnings: [],
  });
  const [handoff, setHandoff] = useState<DeviceHandoffPrepareResponse | null>(null);
  const [handoffStatus, setHandoffStatus] = useState<'idle' | 'handed_off' | 'user_confirmed_sent' | 'cancelled' | 'unknown'>('idle');
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [copiedRecip, setCopiedRecip] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const platform = useMemo(() => detectDevicePlatform(), []);

  useEffect(() => {
    if (!open || !entityId || !customerId || DISALLOWED.has(transactionType)) return;
    let active = true;
    setLoading(true);
    setError(null);
    setHandoff(null);
    setHandoffStatus('idle');
    setShowSchedule(false);
    setScheduledFor('');
    setCc('');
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
        setPolicy(prep.policy || null);
        const list = prep.recipientInfo.contacts || [];
        setContacts(list);
        const approved = prep.policy?.approvedChannels || ['whatsapp', 'sms', 'email'];
        const preferred = (prep.recipientInfo.preferredChannel || 'whatsapp') as 'email' | 'whatsapp' | 'sms';
        const ch = approved.includes(preferred) ? preferred : approved[0] || 'whatsapp';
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

  const smsStats = channel === 'sms' ? estimateSmsSegments(body) : null;

  const handleContactChange = (value: string) => {
    setSelectedContactId(value);
    const c = contacts.find(x => (x.contactId != null ? String(x.contactId) : 'primary') === value);
    if (c) {
      setRecipient(channel === 'email' ? c.email || '' : c.phone || '');
    }
  };

  const handleChannelChange = (next: 'email' | 'whatsapp' | 'sms') => {
    setChannel(next);
    setHandoff(null);
    setHandoffStatus('idle');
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

  const copyInFlightRef = React.useRef<Set<FallbackCopyKind>>(new Set());

  const handleCopyFallback = async (kind: 'message' | 'recipient') => {
    const text = kind === 'message' ? body : recipient.trim();
    if (!text || copyInFlightRef.current.has(kind)) return;
    copyInFlightRef.current.add(kind);
    try {
      const res = await performFallbackCopy({
        kind,
        channel,
        text,
        messageId: handoff?.message.id ?? null,
        platform,
        writeClipboard: val =>
          navigator.clipboard?.writeText
            ? navigator.clipboard.writeText(val)
            : Promise.reject(new Error('Clipboard unavailable')),
        recordEvent: (msgId, payload) => commsApi.recordHandoffEvent(msgId, payload),
      });
      if (res.ok) {
        if (kind === 'message') {
          setCopiedMsg(true);
          window.setTimeout(() => setCopiedMsg(false), 1800);
        } else {
          setCopiedRecip(true);
          window.setTimeout(() => setCopiedRecip(false), 1800);
        }
        triggerShortcutNotice?.(`${kind === 'message' ? 'Message' : 'Recipient'} copied`);
      } else {
        triggerShortcutNotice?.('Clipboard unavailable', 'error');
      }
    } finally {
      copyInFlightRef.current.delete(kind);
    }
  };

  const handleDownloadPdf = async () => {
    if (!onDownloadPdf) return;
    setDownloadingPdf(true);
    try {
      const maybeFile = await onDownloadPdf();
      if (maybeFile instanceof File) {
        const url = URL.createObjectURL(maybeFile);
        const a = window.document.createElement('a');
        a.href = url;
        a.download = maybeFile.name || `${docNumber}.pdf`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      if (handoff?.message.id) {
        void commsApi
          .recordHandoffEvent(handoff.message.id, {
            action: 'pdf_downloaded',
            detail: `Downloaded PDF for manual email attachment (${docNumber})`,
            platform,
          })
          .catch(() => undefined);
      }
      triggerShortcutNotice?.('PDF downloaded — please attach it manually in your email app.');
    } catch (err: any) {
      triggerShortcutNotice?.(err?.message || 'Unable to download PDF', 'error');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleDeviceHandoffOutcome = async (action: 'user_confirmed_sent' | 'cancelled' | 'unknown') => {
    if (!handoff) {
      onClose();
      return;
    }
    setSending(true);
    setError(null);
    try {
      await commsApi.recordHandoffEvent(handoff.message.id, { action, platform });
      setHandoffStatus(action);
      if (action === 'user_confirmed_sent') {
        triggerShortcutNotice?.(`Marked as Sent by Employee via device ${channel}.`);
      } else if (action === 'unknown') {
        triggerShortcutNotice?.('Closed without confirmation — outcome recorded as Unknown.');
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Unable to record outcome');
    } finally {
      setSending(false);
    }
  };

  const handleSend = async () => {
    if (!recipient.trim() || !body.trim()) {
      setError('Recipient and message body are required');
      return;
    }
    const c = contacts.find(x => (x.contactId != null ? String(x.contactId) : 'primary') === selectedContactId);
    setSending(true);
    setError(null);

    // Scheduled follow-ups go to Communication Engine queue (never auto-launch device app in future)
    if (scheduledFor) {
      try {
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
          scheduledFor: new Date(scheduledFor).toISOString(),
          idempotencyKey: idempotencyKey || null,
          aiGenerated: aiMeta.aiGenerated,
          aiRequestRef: aiMeta.ref,
        });
        triggerShortcutNotice?.(`Reminder / message scheduled in Communication Engine (#${res.message.id}).`);
        onClose();
      } catch (err: any) {
        setError(err?.message || 'Failed to schedule communication (your transaction remains saved).');
      } finally {
        setSending(false);
      }
      return;
    }

    // Mode A (Default): Device-Assisted Handoff
    try {
      const prepared = await commsApi.prepareDeviceHandoff({
        channel,
        recipient: recipient.trim(),
        cc: channel === 'email' ? cc.trim() || null : null,
        subject: channel === 'email' ? subject.trim() || null : null,
        body: body.trim(),
        category,
        purpose,
        customerId,
        contactId: c?.contactId ?? null,
        relatedEntityType: transactionType,
        relatedEntityId: entityId,
        templateId,
        idempotencyKey: idempotencyKey ? `${idempotencyKey}:${channel}:device` : null,
        hasDocument: true,
        platform,
        aiGenerated: aiMeta.aiGenerated,
        aiRequestRef: aiMeta.ref,
      });
      setHandoff(prepared);
      try {
        if (channel === 'email') {
          const a = window.document.createElement('a');
          a.href = prepared.handoff.url;
          a.click();
        } else {
          window.open(prepared.handoff.url, '_blank', 'noopener,noreferrer');
        }
      } catch {
        // Fallback buttons remain visible
      }
      await commsApi.recordHandoffEvent(prepared.message.id, {
        action: 'handed_off',
        detail: `Opened device ${channel} app from saved ${transactionType} ${docNumber}`,
        platform,
      });
      setHandoffStatus('handed_off');
      triggerShortcutNotice?.(
        `Opened ${channel} on your device. Press Send there, then click Confirm I Sent This.`
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to prepare device handoff (your transaction remains saved).');
    } finally {
      setSending(false);
    }
  };

  const handleClose = () => {
    if (handoff && handoffStatus === 'handed_off') {
      void handleDeviceHandoffOutcome('unknown');
      return;
    }
    onClose();
  };

  const approvedChannels = policy?.approvedChannels || ['whatsapp', 'sms', 'email'];

  return (
    <ModalShell open onClose={handleClose} size="lg" titleId="txn-comm-prompt-title">
      <ModalHeader
        title="Send this document to the customer?"
        subtitle={`${label} · ${docNumber} — saved safely. Sending is optional.`}
        icon={<Send className="h-4 w-4" />}
        onClose={handleClose}
      />
      <div className="space-y-3.5 overflow-y-auto p-5">
        {loading ? (
          <div className="py-8 text-center text-xs text-slate-500">Preparing contacts and draft…</div>
        ) : (
          <>
            {alreadySent && (
              <InlineAlert tone="warning">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Already recorded on {alreadySent.channel} (status:{' '}
                  <strong>{formatMessageStatusLabel(alreadySent.status)}</strong>, id #{alreadySent.id}).
                </span>
              </InlineAlert>
            )}
            {aiMeta.warnings.length > 0 && (
              <InlineAlert tone="info">{aiMeta.warnings.join(' ')}</InlineAlert>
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
                  {approvedChannels.includes('whatsapp') && <option value="whatsapp">WhatsApp (Device)</option>}
                  {approvedChannels.includes('sms') && <option value="sms">SMS (Device)</option>}
                  {approvedChannels.includes('email') && <option value="email">Email (Device)</option>}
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
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Subject">
                  <input value={subject} onChange={e => setSubject(e.target.value)} className="app-input" />
                </FormField>
                <FormField label="CC (optional)">
                  <input
                    value={cc}
                    onChange={e => setCc(e.target.value)}
                    className="app-input"
                    placeholder="accounts@customer.com"
                  />
                </FormField>
              </div>
            )}

            {channel === 'email' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-2xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                <span>
                  <strong>Manual attachment required:</strong> mailto: links do not attach PDFs automatically. Download the PDF and attach it manually in your email app.
                </span>
                {onDownloadPdf && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadPdf()}
                    disabled={downloadingPdf}
                    className="btn btn-secondary btn-sm shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {downloadingPdf ? 'Preparing…' : 'Download PDF'}
                  </button>
                )}
              </div>
            )}

            {channel === 'sms' && (smsStats && smsStats.segments > 1 || platform === 'desktop') && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-2xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                {smsStats && smsStats.segments > 1 && (
                  <span>
                    Long SMS: {smsStats.chars} chars ≈ <strong>{smsStats.segments} segments</strong> ({smsStats.encoding.toUpperCase()}).{' '}
                  </span>
                )}
                {platform === 'desktop' && (
                  <span>Desktop browsers may lack an SMS handler — copy fallbacks are available below.</span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Message preview (review before sending)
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

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void handleCopyFallback('message')} className="btn btn-secondary btn-sm">
                {copiedMsg ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedMsg ? 'Copied message' : 'Copy message'}
              </button>
              <button type="button" onClick={() => void handleCopyFallback('recipient')} className="btn btn-secondary btn-sm">
                {copiedRecip ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedRecip ? 'Copied recipient' : 'Copy recipient'}
              </button>
              <button
                type="button"
                onClick={() => setShowSchedule(prev => !prev)}
                className="btn btn-secondary btn-sm"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                {showSchedule ? 'Hide schedule' : 'Schedule / Remind me later'}
              </button>
              <StatusBadge tone="neutral">{category}</StatusBadge>
              {contacts.some(c => !c.eligibleForCategory) && (
                <span className="inline-flex items-center gap-1 text-2xs text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3 w-3" /> Restricted contacts filtered
                </span>
              )}
            </div>

            {showSchedule && (
              <FormField label="Schedule for later (queued in Communication Engine)">
                <input
                  type="datetime-local"
                  value={scheduledFor}
                  onChange={e => setScheduledFor(e.target.value)}
                  className="app-input w-auto text-xs"
                />
              </FormField>
            )}

            <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
              <span>
                Message content leaves Prime ERP and opens your device&apos;s {channel} app for manual review and sending. Nothing is sent automatically.
              </span>
            </div>

            {handoff && handoffStatus === 'handed_off' && (
              <div
                role="status"
                className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-2xs text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200"
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  Handed off to device {channel} app — please confirm after you press Send.
                </div>
                {handoff.handoff.warning && (
                  <div className="mt-1 text-amber-800 dark:text-amber-300">{handoff.handoff.warning}</div>
                )}
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDeviceHandoffOutcome('user_confirmed_sent')}
                    disabled={sending}
                    className="btn btn-primary btn-sm"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Confirm I Sent This
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeviceHandoffOutcome('cancelled')}
                    disabled={sending}
                    className="btn btn-secondary btn-sm"
                  >
                    Cancel
                  </button>
                  <a
                    href={handoff.handoff.url}
                    target={channel === 'email' ? undefined : '_blank'}
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Again
                  </a>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <footer className="modal-foot flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-white/10">
        <button type="button" onClick={handleClose} className="btn btn-secondary">
          Not now
        </button>
        {!(handoff && handoffStatus === 'handed_off') && (
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={sending || loading}
            className="btn btn-primary"
          >
            <Send className="h-4 w-4" />
            {scheduledFor ? 'Schedule send' : `Send using device (${channel})`}
          </button>
        )}
      </footer>
    </ModalShell>
  );
};

