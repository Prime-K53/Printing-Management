import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Paperclip,
  Send,
  ShieldCheck,
  Sparkles,
  CalendarClock,
} from 'lucide-react';
import { commsApi } from '../../services/v2Api';
import { ModalHeader, ModalShell } from '../common/ui';
import { useAccounting } from '../../context/AccountingContext';
import type { DocumentPreviewModel } from '../../types/documents';
import {
  formatDeliveryStateLabel,
  normalizePhoneToInternational,
  type WhatsAppDeliveryState,
} from '../../shared/whatsapp';
import type { ShareLinkAccessPolicy, WhatsAppDeliveryDto } from '../../services/whatsappApi';
import {
  confirmWhatsAppSent,
  createClientRequestId,
  deliverViaWhatsApp,
  generatePdfFileFromPreviewModel,
  markWhatsAppCancelled,
  resolveCountryContextFromProfile,
  resolveDocumentPdfById,
  resolveRecipientPhoneCandidate,
} from '../../services/whatsappDelivery';
import { whatsappApi } from '../../services/whatsappApi';

export type SendChannel = 'email' | 'whatsapp' | 'sms';

export interface SendDocumentPayload {
  documentType: string;
  documentNumber: string;
  title?: string;
  recipientName?: string;
  recipientEmail?: string;
  recipientPhone?: string;
  amountLabel?: string;
  statusLabel?: string;
  dateLabel?: string;
  summaryText?: string;
  /** Semantic routing metadata for shared WhatsApp PDF/link delivery */
  sourceModule?: string;
  documentKind?: string;
  documentId?: number;
  customerId?: number | string;
  vendorId?: number | string;
  periodStart?: string;
  periodEnd?: string;
  pdfModel?: DocumentPreviewModel;
  resolvePdfFile?: () => Promise<File | null>;
  accessPolicy?: ShareLinkAccessPolicy;
  /** Optional custom server-side dispatch callback (e.g. quote status -> sent). */
  onCustomSend?: (args: {
    channel: SendChannel;
    recipient: string;
    subject: string;
    body: string;
  }) => Promise<void>;
}

function inferDocumentKind(documentType: string, explicitKind?: string): string | undefined {
  if (explicitKind) return explicitKind;
  const t = String(documentType || '').toLowerCase();
  if (t.includes('credit')) return 'credit_memo';
  if (t.includes('sales receipt')) return 'sales_receipt';
  if (t.includes('pos receipt')) return 'pos_receipt';
  if (t.includes('receipt')) return 'payment_receipt';
  if (t.includes('quote') || t.includes('quotation')) return 'quote';
  if (t.includes('estimate')) return 'estimate';
  if (t.includes('purchase order')) return 'purchase_order';
  if (t.includes('supplier statement') || t.includes('vendor statement')) return 'vendor_statement';
  if (t.includes('statement')) return 'customer_statement';
  if (t.includes('delivery')) return 'delivery_note';
  if (t.includes('contract')) return 'contract';
  if (t.includes('exam')) return 'exam_batch';
  if (t.includes('bill')) return 'bill';
  if (t.includes('invoice')) return 'invoice';
  return undefined;
}

export const SendDocumentModal: React.FC<{
  open: boolean;
  onClose: () => void;
  document: SendDocumentPayload | null;
  onSent?: (channel: SendChannel, recipient: string) => void;
}> = ({ open, onClose, document: doc, onSent }) => {
  const { companyProfile, customers, vendors, triggerShortcutNotice } = useAccounting();
  const [recipient, setRecipient] = useState('');
  const [body, setBody] = useState('');
  const [includeDocumentAttachment, setIncludeDocumentAttachment] = useState(true);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deliveryState, setDeliveryState] = useState<WhatsAppDeliveryState>('prepared');
  const [activeDelivery, setActiveDelivery] = useState<WhatsAppDeliveryDto | null>(null);
  const [launchUrl, setLaunchUrl] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareHint, setShareHint] = useState<string | null>(null);
  const [unavailableNotice, setUnavailableNotice] = useState<string | null>(null);
  const [channel, setChannel] = useState<SendChannel>('whatsapp');
  const [emailTo, setEmailTo] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [authorizedContacts, setAuthorizedContacts] = useState<Array<{ contactId: number | null; name: string; role: string | null; email: string | null; phone: string | null; eligibleForCategory: boolean }>>([]);
  const clientReqRef = useRef<string>('');
  const customSendRanRef = useRef(false);
  const initializedKeyRef = useRef<string | null>(null);
  const latestDocRef = useRef<SendDocumentPayload | null>(doc);
  latestDocRef.current = doc;

  const countryContext = useMemo(
    () => resolveCountryContextFromProfile(companyProfile),
    [companyProfile]
  );

  const resolvedParty = useMemo(() => {
    if (!doc) return { phone: '', customerId: undefined, vendorId: undefined };
    return resolveRecipientPhoneCandidate({
      explicitPhone: doc.recipientPhone,
      customerId: doc.customerId,
      vendorId: doc.vendorId,
      recipientName: doc.recipientName,
      customers,
      vendors,
    });
  }, [doc, customers, vendors]);

  const inferredKind = doc ? inferDocumentKind(doc.documentType, doc.documentKind) : undefined;
  const hasDocumentReference = Boolean(inferredKind && doc?.documentId && Number(doc.documentId) > 0);
  const docSessionKey =
    open && doc
      ? `${doc.sourceModule || ''}|${doc.documentKind || ''}|${doc.documentId ?? ''}|${doc.documentNumber || ''}`
      : null;

  useEffect(() => {
    if (!open || !doc || !docSessionKey) {
      initializedKeyRef.current = null;
      return;
    }
    if (initializedKeyRef.current === docSessionKey) {
      return;
    }
    initializedKeyRef.current = docSessionKey;
    setRecipient(resolvedParty.phone || '');
    const companyName = companyProfile.name || 'Prime Printing';
    const greeting = doc.recipientName ? `Hello ${doc.recipientName},` : 'Hello,';
    const parts = [
      greeting,
      '',
      `Please find details for ${doc.documentType} ${doc.documentNumber}${doc.title ? ` (${doc.title})` : ''}.`,
      doc.dateLabel ? `Date: ${doc.dateLabel}` : null,
      doc.amountLabel ? `Amount: ${doc.amountLabel}` : null,
      doc.statusLabel ? `Status: ${doc.statusLabel}` : null,
      doc.summaryText ? `\n${doc.summaryText}` : null,
      '',
      `Regards,\n${companyName}`,
    ].filter((line): line is string => line !== null);
    setBody(parts.join('\n'));
    setIncludeDocumentAttachment(true);
    setError(null);
    setCopied(false);
    setCopiedLink(false);
    setDeliveryState('prepared');
    setActiveDelivery(null);
    setLaunchUrl(null);
    setShareUrl(null);
    setShareHint(null);
    setUnavailableNotice(null);
    setChannel('whatsapp');
    setEmailTo(doc.recipientEmail || '');
    setScheduledFor('');
    setAuthorizedContacts([]);
    clientReqRef.current = createClientRequestId(doc.sourceModule || 'send_modal');
    customSendRanRef.current = false;
    const cid = Number(doc.customerId);
    const kind = inferDocumentKind(doc.documentType, doc.documentKind);
    const isDisallowed = kind === 'bill' || kind === 'supplier_bill' || kind === 'general_journal' || kind === 'journal_entry';
    if (Number.isInteger(cid) && cid > 0 && !isDisallowed) {
      commsApi
        .customerRecipients(cid, kind === 'invoice' || kind === 'customer_statement' || kind === 'credit_memo' ? 'transactional' : 'operational', kind || 'general')
        .then(info => {
          setAuthorizedContacts(info.contacts || []);
          const firstEmail = info.contacts.find(c => c.eligibleForCategory && c.email)?.email;
          if (!doc.recipientEmail && firstEmail) setEmailTo(firstEmail);
        })
        .catch(() => undefined);
    }
  }, [open, doc, docSessionKey, companyProfile.name, resolvedParty.phone]);

  useEffect(() => {
    if (open && deliveryState === 'prepared' && !recipient && resolvedParty.phone) {
      setRecipient(resolvedParty.phone);
    }
  }, [open, deliveryState, recipient, resolvedParty.phone]);

  if (!open || !doc) return null;

  const phoneValidation = normalizePhoneToInternational(recipient, countryContext);
  const canSend = body.trim().length > 0 && !sending;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
      triggerShortcutNotice?.('Document message copied to clipboard');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      triggerShortcutNotice?.('Unable to copy to clipboard', 'error');
    }
  };

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      triggerShortcutNotice?.('Protected document link copied');
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      triggerShortcutNotice?.('Unable to copy link', 'error');
    }
  };

  const handleCancelOrClose = async () => {
    if (activeDelivery && deliveryState === 'whatsapp_opened') {
      try {
        await markWhatsAppCancelled(activeDelivery, 'Closed before confirming sent');
      } catch {
        // non-fatal
      }
    }
    onClose();
  };

  const handleConfirmSent = async () => {
    if (!activeDelivery || sending) return;
    const currentDoc = latestDocRef.current || doc;
    setSending(true);
    setError(null);
    try {
      const confirmed = await confirmWhatsAppSent(activeDelivery);
      setActiveDelivery(confirmed);
      setDeliveryState('user_confirmed_sent');
      if (currentDoc.onCustomSend && !customSendRanRef.current) {
        customSendRanRef.current = true;
        await currentDoc.onCustomSend({
          channel: 'whatsapp',
          recipient: confirmed.recipientPhone,
          subject: `${currentDoc.documentType} ${currentDoc.documentNumber}`,
          body: body.trim(),
        });
      }
      triggerShortcutNotice?.(
        `${currentDoc.documentType} ${currentDoc.documentNumber} confirmed sent to ${confirmed.recipientPhone}`
      );
      onSent?.('whatsapp', confirmed.recipientPhone);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Unable to confirm delivery');
    } finally {
      setSending(false);
    }
  };

  const isDisallowedCustomerComm =
    inferredKind === 'bill' ||
    inferredKind === 'supplier_bill' ||
    inferredKind === 'general_journal' ||
    inferredKind === 'journal_entry';

  const handleAiDraft = async () => {
    if (!doc || isDisallowedCustomerComm) return;
    setAiBusy(true);
    setError(null);
    try {
      const scenarioMap: Record<string, string> = {
        invoice: 'invoice_email',
        quote: 'quotation_follow_up',
        estimate: 'quotation_follow_up',
        payment_receipt: 'payment_reminder',
      };
      const draft = await commsApi.aiDraft({
        scenario: (inferredKind && scenarioMap[inferredKind]) || 'general_follow_up',
        tone: 'professional',
        channel,
        customerId: resolvedParty.customerId ? Number(resolvedParty.customerId) : null,
        relatedEntityType: inferredKind || null,
        relatedEntityId: doc.documentId ?? null,
      });
      setBody(draft.body);
      triggerShortcutNotice?.(
        draft.providerConfigured ? 'AI draft generated' : 'ERP-grounded draft prepared'
      );
    } catch (err: any) {
      setError(err?.message || 'Unable to generate AI draft');
    } finally {
      setAiBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSend) return;

    // Route Email/SMS (or scheduled WhatsApp) through the central Communication Engine
    if (channel !== 'whatsapp' || scheduledFor) {
      const target = channel === 'email' ? emailTo.trim() : phoneValidation.ok ? phoneValidation.e164 : recipient.trim();
      if (!target) {
        setError(channel === 'email' ? 'Enter a valid recipient email address' : 'Enter a valid recipient phone number');
        return;
      }
      setSending(true);
      setError(null);
      try {
        const res = await commsApi.send({
          channel,
          recipient: target,
          subject: channel === 'email' ? `${doc.documentType} ${doc.documentNumber}` : null,
          body: body.trim(),
          category: 'transactional',
          purpose: inferredKind ? `send_${inferredKind}` : 'send_document',
          customerId: resolvedParty.customerId ? Number(resolvedParty.customerId) : null,
          relatedEntityType: inferredKind || null,
          relatedEntityId: doc.documentId ?? null,
          scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : null,
          idempotencyKey: doc.documentId ? `txn:${inferredKind || 'doc'}:${doc.documentId}:send_${inferredKind || 'doc'}` : null,
        });
        if (doc.onCustomSend && !customSendRanRef.current && res.message.status !== 'failed') {
          customSendRanRef.current = true;
          await doc.onCustomSend({
            channel,
            recipient: target,
            subject: `${doc.documentType} ${doc.documentNumber}`,
            body: body.trim(),
          });
        }
        triggerShortcutNotice?.(
          res.message.status === 'failed'
            ? `Message blocked/failed (${res.message.error || 'provider not configured'}) — document remains saved.`
            : scheduledFor
            ? `${doc.documentType} scheduled in Communication Engine`
            : `${doc.documentType} recorded (${res.message.status})`,
          res.message.status === 'failed' ? 'error' : 'success'
        );
        onSent?.(channel, target);
        if (res.message.status !== 'failed') onClose();
      } catch (err: any) {
        setError(err?.message || 'Unable to queue message — document remains saved.');
      } finally {
        setSending(false);
      }
      return;
    }

    if (!phoneValidation.ok) {
      setError(phoneValidation.reason);
      return;
    }

    setSending(true);
    setError(null);
    setUnavailableNotice(null);

    try {
      const resolvePdf = includeDocumentAttachment
        ? doc.resolvePdfFile
          ? doc.resolvePdfFile
          : doc.pdfModel
            ? () => generatePdfFileFromPreviewModel(doc.pdfModel!, companyProfile.name)
            : hasDocumentReference
              ? () =>
                  resolveDocumentPdfById(
                    inferredKind!,
                    Number(doc.documentId),
                    companyProfile.currency || 'MWK',
                    companyProfile.name
                  )
              : undefined
        : undefined;

      const result = await deliverViaWhatsApp({
        sourceModule: doc.sourceModule || 'send_modal',
        clientRequestId: clientReqRef.current,
        documentKind: inferredKind || null,
        documentId: doc.documentId ?? null,
        documentNumber: doc.documentNumber,
        customerId: resolvedParty.customerId ?? null,
        vendorId: resolvedParty.vendorId ?? null,
        recipientName: doc.recipientName || null,
        recipientPhone: phoneValidation.e164,
        countryContext,
        message: body.trim(),
        resolveAttachmentFile: resolvePdf,
        allowSecureLinkFallback: Boolean(includeDocumentAttachment && hasDocumentReference),
        accessPolicy: doc.accessPolicy || 'recipient_verified',
        periodStart: doc.periodStart ?? null,
        periodEnd: doc.periodEnd ?? null,
        currencyCode: companyProfile.currency || 'MWK',
      });

      setDeliveryState(result.state);
      if (result.delivery) setActiveDelivery(result.delivery);
      if (result.whatsappUrl) setLaunchUrl(result.whatsappUrl);
      if (result.shareUrl) setShareUrl(result.shareUrl);
      if (result.shareVerificationHint) setShareHint(result.shareVerificationHint);
      if (result.finalMessage && result.finalMessage !== body.trim()) {
        setBody(result.finalMessage);
      }

      if (!result.ok) {
        if (result.whatsappUnavailable) {
          setUnavailableNotice(result.errorMessage || 'Unable to open WhatsApp automatically.');
        } else {
          setError(result.errorMessage || 'Delivery preparation failed');
        }
        // Reset request ID so the user can retry after fixing phone or unblocking popup
        clientReqRef.current = createClientRequestId(doc.sourceModule || 'send_modal');
        return;
      }

      triggerShortcutNotice?.(
        `WhatsApp opened for ${doc.documentType} ${doc.documentNumber} — review and send in WhatsApp, then click Confirm Sent.`
      );
    } catch (err: any) {
      setDeliveryState('failed');
      setError(err?.message || 'Unable to prepare message delivery.');
      clientReqRef.current = createClientRequestId(doc.sourceModule || 'send_modal');
    } finally {
      setSending(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={handleCancelOrClose}
      size="3xl"
      titleId="send-document-modal-title"
      className="!max-w-[820px]"
    >
      <ModalHeader
        title={`Send ${doc.documentType}`}
        subtitle={`${doc.documentNumber}${doc.recipientName ? ` · ${doc.recipientName}` : ''}`}
        icon={<Send className="h-4 w-4" />}
        onClose={handleCancelOrClose}
        titleId="send-document-modal-title"
      />

      <form id="send-document-form" onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_272px]">
            <div className="space-y-3">
              {!isDisallowedCustomerComm && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-white/[0.06]">
                    {(['whatsapp', 'email', 'sms'] as SendChannel[]).map(ch => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setChannel(ch)}
                        className={`rounded-md px-2.5 py-1 text-2xs font-semibold capitalize ${
                          channel === ch
                            ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {ch}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void handleAiDraft()}
                    className="btn btn-secondary px-2 py-1 text-2xs"
                  >
                    <Sparkles className="h-3 w-3" /> {aiBusy ? 'Drafting…' : 'AI Draft'}
                  </button>
                </div>
              )}

              {authorizedContacts.length > 0 && !isDisallowedCustomerComm && (
                <div>
                  <label className="app-label">Authorized contact</label>
                  <select
                    className="app-input text-xs"
                    defaultValue=""
                    onChange={e => {
                      const picked = authorizedContacts.find(c => String(c.contactId ?? 'primary') === e.target.value);
                      if (picked) {
                        if (picked.phone) setRecipient(picked.phone);
                        if (picked.email) setEmailTo(picked.email);
                      }
                    }}
                  >
                    <option value="">Select authorized contact…</option>
                    {authorizedContacts.map(c => (
                      <option
                        key={c.contactId ?? 'primary'}
                        value={String(c.contactId ?? 'primary')}
                        disabled={!c.eligibleForCategory}
                      >
                        {c.name}
                        {c.role ? ` (${c.role})` : ''}
                        {!c.eligibleForCategory ? ' — not authorized' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {channel === 'email' ? (
                <div>
                  <label className="app-label" htmlFor="send-recipient-email">
                    Recipient email address
                  </label>
                  <input
                    id="send-recipient-email"
                    type="email"
                    value={emailTo}
                    onChange={e => {
                      setEmailTo(e.target.value);
                      setError(null);
                    }}
                    placeholder="billing@customer.com"
                    className="app-input"
                    required
                  />
                </div>
              ) : (
                <div>
                  <label className="app-label" htmlFor="send-recipient-phone">
                    Recipient phone number
                  </label>
                  <input
                    id="send-recipient-phone"
                    type="tel"
                    value={recipient}
                    onChange={e => {
                      setRecipient(e.target.value);
                      setError(null);
                    }}
                    placeholder={`+${countryContext.callingCode || '265'} 999 000 000`}
                    className="app-input app-input-mono"
                    required
                  />
                  <div className="mt-1 flex items-center justify-between text-2xs">
                    {phoneValidation.ok ? (
                      <span className="text-emerald-700 dark:text-emerald-300">
                        Normalized international number: <strong className="font-mono">{phoneValidation.e164}</strong>
                      </span>
                    ) : (
                      <span className="text-slate-500 dark:text-slate-400">
                        {phoneValidation.reason}
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div>
                <label className="app-label" htmlFor="send-message-body">
                  Message
                </label>
                <textarea
                  id="send-message-body"
                  value={body}
                  onChange={e => setBody(e.target.value)}
                  rows={8}
                  className="app-input"
                  required
                />
              </div>

              {!isDisallowedCustomerComm && (
                <div className="flex items-center gap-2 text-2xs text-slate-600 dark:text-slate-400">
                  <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                  <span>Schedule (optional):</span>
                  <input
                    type="datetime-local"
                    value={scheduledFor}
                    onChange={e => setScheduledFor(e.target.value)}
                    className="app-input w-auto py-1 text-2xs"
                  />
                </div>
              )}

              {(hasDocumentReference || doc.pdfModel || doc.resolvePdfFile) && (
                <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 text-2xs text-slate-700 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={includeDocumentAttachment}
                    onChange={e => setIncludeDocumentAttachment(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <span className="inline-flex items-center gap-1 font-semibold">
                      <Paperclip className="h-3 w-3" />
                      Attach PDF when supported by device, or include a protected document link
                    </span>
                    <span className="mt-0.5 block text-slate-500 dark:text-slate-400">
                      Protected links expire automatically and require recipient verification before opening.
                    </span>
                  </span>
                </label>
              )}

              {deliveryState === 'whatsapp_opened' && (
                <div
                  role="status"
                  className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-2xs text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    Conversation opened — review and send the message, then confirm below.
                  </div>
                  {shareHint && (
                    <div className="mt-1 text-blue-800 dark:text-blue-300">
                      Recipient verification: <strong>{shareHint}</strong>
                    </div>
                  )}
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleConfirmSent}
                      disabled={sending}
                      className="btn btn-primary btn-sm"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Confirm Sent
                    </button>
                    {launchUrl && (
                      <a
                        href={launchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary btn-sm"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open Conversation Again
                      </a>
                    )}
                    {shareUrl && (
                      <button
                        type="button"
                        onClick={handleCopyShareLink}
                        className="btn btn-secondary btn-sm"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {copiedLink ? 'Link Copied' : 'Copy Protected Link'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {unavailableNotice && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-2xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <div>
                      <div>{unavailableNotice}</div>
                      {launchUrl && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <a
                            href={launchUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setUnavailableNotice(null);
                              setDeliveryState('whatsapp_opened');
                              if (activeDelivery) {
                                void whatsappApi
                                  .updateDeliveryState(activeDelivery.id, {
                                    state: 'whatsapp_opened',
                                    communicationMessageId: activeDelivery.communicationMessageId,
                                  })
                                  .then(res => setActiveDelivery(res.delivery))
                                  .catch(() => undefined);
                              }
                            }}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open Conversation Link
                          </a>
                          <button
                            type="button"
                            onClick={handleCopy}
                            className="btn btn-secondary btn-sm"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            Copy Message
                          </button>
                          {activeDelivery && (
                            <button
                              type="button"
                              onClick={handleConfirmSent}
                              disabled={sending}
                              className="btn btn-secondary btn-sm"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Confirm Sent
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-2xs text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <div className="modal-paper space-y-2 p-3.5 text-caption lg:sticky lg:top-0 lg:self-start">
              <div className="modal-section-title">
                <span>Dispatch preview</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Document</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {doc.documentNumber}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Type</span>
                <span className="text-slate-700 dark:text-slate-200">{doc.documentType}</span>
              </div>
              {doc.recipientName && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Party</span>
                  <span className="truncate text-right text-slate-700 dark:text-slate-200">
                    {doc.recipientName}
                  </span>
                </div>
              )}
              {doc.dateLabel && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Date</span>
                  <span className="font-mono text-slate-700 dark:text-slate-200">
                    {doc.dateLabel}
                  </span>
                </div>
              )}
              {doc.statusLabel && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Status</span>
                  <span className="capitalize text-slate-700 dark:text-slate-200">
                    {doc.statusLabel}
                  </span>
                </div>
              )}
              {doc.amountLabel && (
                <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 font-semibold dark:border-white/[0.08]">
                  <span className="text-slate-600 dark:text-slate-300">Amount</span>
                  <span className="font-mono text-brand-600 dark:text-brand-400">
                    {doc.amountLabel}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-2 text-2xs">
                <span className="text-slate-500 dark:text-slate-400">Delivery state</span>
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {formatDeliveryStateLabel(deliveryState)}
                </span>
              </div>
              <div className="flex justify-between gap-2 text-2xs">
                <span className="text-slate-500 dark:text-slate-400">Characters</span>
                <span className="font-mono text-slate-700 dark:text-slate-200">
                  {body.length.toLocaleString()}
                </span>
              </div>

              <button
                type="button"
                onClick={handleCopy}
                className="btn btn-secondary mt-2 w-full justify-center text-2xs"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied message' : 'Copy message text'}
              </button>

              <p className="flex items-start gap-1.5 pt-1 text-2xs text-slate-500 dark:text-slate-400">
                <FileText className="mt-0.5 h-3 w-3 shrink-0" />
                Delivery states and protected link accesses are logged with full audit history.
              </p>
            </div>
          </div>
        </div>

        <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {phoneValidation.ok ? phoneValidation.e164 : recipient.trim() || 'No recipient phone entered'}
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleCancelOrClose}
              className="btn btn-secondary modal-btn-secondary"
            >
              Cancel
            </button>
            {deliveryState === 'whatsapp_opened' && activeDelivery ? (
              <button
                type="button"
                onClick={handleConfirmSent}
                disabled={sending}
                className="btn modal-btn-primary"
              >
                <Check className="h-3.5 w-3.5" />
                {sending ? 'Confirming…' : 'Confirm Sent'}
              </button>
            ) : (
              <button
                type="submit"
                form="send-document-form"
                disabled={!canSend}
                className="btn modal-btn-primary"
              >
                <Send className="h-3.5 w-3.5" />
                {sending ? 'Sending…' : 'Send'}
              </button>
            )}
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};

export default SendDocumentModal;
