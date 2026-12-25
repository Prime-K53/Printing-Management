import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  Bell,
  Bot,
  CalendarClock,
  Check,
  Coins,
  Copy,
  ExternalLink,
  FileText,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  commsApi,
  CommunicationDeliveryEvent,
  CommunicationMessage,
  CommunicationTemplate,
  CompanyCommunicationPolicy,
  Consent,
  ProviderStatusInfo,
  Suppression,
} from '../../services/v2Api';
import {
  DEFAULT_COMMUNICATION_POLICY,
  detectDevicePlatform,
  estimateSmsSegments,
  formatDeliveryModeLabel,
  formatMessageStatusLabel,
  performFallbackCopy,
  type FallbackCopyKind,
} from '../../shared/deviceMessaging';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { formatCurrency } from '../../utils/currency';
import {
  Button,
  FormField,
  InlineAlert,
  LoadingState,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  Panel,
  StatCard,
  StatusBadge,
  Tabs,
} from '../common/ui';
import { normalizePhoneToInternational } from '../../shared/whatsapp';
import {
  deliverViaWhatsApp,
  openWhatsAppConversation,
  resolveCountryContextFromProfile,
} from '../../services/whatsappDelivery';
import { RemindersFollowUpsPanel } from './RemindersFollowUpsPanel';
import { ActivityLogPanel } from './ActivityLogPanel';

interface InboxCache {
  messages: CommunicationMessage[];
  templates: CommunicationTemplate[];
  suppressions: Suppression[];
  consents: Consent[];
  costs: any;
  providers: ProviderStatusInfo[];
}

type Tab = 'inbox' | 'templates' | 'suppressions' | 'reminders' | 'activity' | 'defaults';
type InboxSection = 'all' | 'inbox' | 'outbox' | 'scheduled' | 'drafts' | 'failed';

const SECTIONS: Array<{ id: InboxSection; label: string }> = [
  { id: 'all', label: 'All Messages' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'outbox', label: 'Outbox' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'failed', label: 'Failed' },
];

export const InboxView: React.FC = () => {
  const { companyProfile, customers, triggerShortcutNotice } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';

  const [tab, setTab] = useState<Tab>('inbox');
  const [section, setSection] = useState<InboxSection>('all');
  const [channelFilter, setChannelFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [search, setSearch] = useState('');

  const initialCache = useMemo(
    () => getViewCache<InboxCache>('communications-inbox:list', activeCompany?.id),
    [activeCompany?.id]
  );
  const [messages, setMessages] = useState<CommunicationMessage[]>(() => initialCache?.messages ?? []);
  const [templates, setTemplates] = useState<CommunicationTemplate[]>(() => initialCache?.templates ?? []);
  const [suppressions, setSuppressions] = useState<Suppression[]>(() => initialCache?.suppressions ?? []);
  const [consents, setConsents] = useState<Consent[]>(() => initialCache?.consents ?? []);
  const [costs, setCosts] = useState<any>(() => initialCache?.costs ?? null);
  const [providers, setProviders] = useState<ProviderStatusInfo[]>(() => initialCache?.providers ?? []);
  const [loading, setLoading] = useState(() => !initialCache);

  const [sendForm, setSendForm] = useState({
    channel: 'whatsapp' as 'sms' | 'whatsapp' | 'email',
    customerId: '',
    recipient: '',
    cc: '',
    subject: '',
    body: '',
    category: 'operational' as 'transactional' | 'operational' | 'marketing' | 'internal',
    scheduledFor: '',
  });
  const [policy, setPolicy] = useState<CompanyCommunicationPolicy>(DEFAULT_COMMUNICATION_POLICY);
  const [policySaving, setPolicySaving] = useState(false);
  const [activeHandoffMsgId, setActiveHandoffMsgId] = useState<number | null>(null);
  const [useOptionalProvider, setUseOptionalProvider] = useState(false);
  const devicePlatform = useMemo(() => detectDevicePlatform(), []);
  const [aiTone, setAiTone] = useState('professional');
  const [aiScenario, setAiScenario] = useState('general_follow_up');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiWarnings, setAiWarnings] = useState<string[]>([]);
  const [aiMeta, setAiMeta] = useState<{ aiGenerated: boolean; ref: string | null }>({ aiGenerated: false, ref: null });

  const [templateForm, setTemplateForm] = useState({
    name: '',
    channel: 'whatsapp',
    category: 'transactional',
    purpose: 'general',
    subject: '',
    body: '',
  });
  const [suppForm, setSuppForm] = useState({ channel: 'whatsapp', recipient: '', reason: '' });
  const [sending, setSending] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);
  const [lastLaunchFallback, setLastLaunchFallback] = useState<{
    messageId: number | null;
    channel: 'whatsapp' | 'sms' | 'email';
    url: string;
    recipient: string;
    body: string;
    reason: string;
  } | null>(null);
  const copyInFlightRef = React.useRef<Set<FallbackCopyKind>>(new Set());
  const [copiedFallbackKind, setCopiedFallbackKind] = useState<FallbackCopyKind | null>(null);

  // Detail drawer state
  const [selectedDetail, setSelectedDetail] = useState<{
    message: CommunicationMessage;
    events: CommunicationDeliveryEvent[];
    thread: CommunicationMessage[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [replyBody, setReplyBody] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [aiAnalysis, setAiAnalysis] = useState<any | null>(null);
  const [aiReplyWarning, setAiReplyWarning] = useState<string[]>([]);
  const [matchCustomerId, setMatchCustomerId] = useState('');

  // Transaction defaults state
  const [txnTypes, setTxnTypes] = useState<Array<{ key: string; label: string; category: string; purpose: string; mode: string }>>([]);
  const [txnSettings, setTxnSettings] = useState<Record<string, 'suggest_and_confirm' | 'auto_send' | 'disabled'>>({});
  const [txnSaving, setTxnSaving] = useState(false);

  const countryContext = useMemo(
    () => resolveCountryContextFromProfile(companyProfile),
    [companyProfile]
  );

  const phonePreview = useMemo(() => {
    if (sendForm.channel === 'email') return null;
    return normalizePhoneToInternational(sendForm.recipient, countryContext);
  }, [sendForm.channel, sendForm.recipient, countryContext]);

  const load = useCallback(async () => {
    if (!getViewCache('communications-inbox:list', activeCompany?.id)) {
      setLoading(true);
    }
    try {
      const [m, t, s, c, cost, prov, pol] = await Promise.all([
        commsApi.messages({
          section,
          channel: channelFilter || undefined,
          category: categoryFilter || undefined,
          search: search.trim() || undefined,
          limit: 120,
        }),
        commsApi.templates(),
        commsApi.suppressions(),
        commsApi.consents(),
        commsApi.costs().catch(() => null),
        commsApi.providers().catch(() => ({ providers: [] })),
        commsApi.policy().catch(() => ({ policy: DEFAULT_COMMUNICATION_POLICY })),
      ]);
      const next: InboxCache = {
        messages: m.messages || [],
        templates: t.templates || [],
        suppressions: s.suppressions || [],
        consents: c.consents || [],
        costs: cost,
        providers: prov.providers || [],
      };
      setMessages(next.messages);
      setTemplates(next.templates);
      setSuppressions(next.suppressions);
      setConsents(next.consents);
      setCosts(next.costs);
      setProviders(next.providers);
      if (pol?.policy) setPolicy(pol.policy);
      setViewCache('communications-inbox:list', next, activeCompany?.id);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load communications', 'error');
    } finally {
      setLoading(false);
    }
  }, [triggerShortcutNotice, activeCompany?.id, section, channelFilter, categoryFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (tab === 'defaults') {
      commsApi
        .transactionSettings()
        .then(res => {
          setTxnTypes(res.types || []);
          setTxnSettings(res.settings || {});
        })
        .catch(() => undefined);
      commsApi
        .policy()
        .then(res => {
          if (res?.policy) setPolicy(res.policy);
        })
        .catch(() => undefined);
    }
  }, [tab]);

  const openDetail = async (id: number) => {
    setDetailLoading(true);
    setAiAnalysis(null);
    setAiReplyWarning([]);
    setReplyBody('');
    setMatchCustomerId('');
    try {
      const detail = await commsApi.messageDetail(id);
      setSelectedDetail(detail);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Unable to load message detail', 'error');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleAiDraft = async () => {
    setAiBusy(true);
    setAiWarnings([]);
    try {
      const draft = await commsApi.aiDraft({
        scenario: aiScenario,
        tone: aiTone,
        channel: sendForm.channel,
        customerId: sendForm.customerId ? Number(sendForm.customerId) : null,
      });
      setSendForm(prev => ({
        ...prev,
        subject: prev.channel === 'email' ? draft.subject : prev.subject,
        body: draft.body,
      }));
      setAiWarnings(draft.warnings || []);
      setAiMeta({ aiGenerated: true, ref: draft.traceRef });
      triggerShortcutNotice(
        draft.providerConfigured ? 'AI draft generated' : 'Deterministic ERP-grounded draft generated (no LLM key configured)'
      );
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'AI draft failed', 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const send = async (saveAsDraft = false) => {
    if (!sendForm.recipient.trim() || !sendForm.body.trim()) {
      triggerShortcutNotice('Recipient and message are required', 'error');
      return;
    }
    setSending(true);
    setLastLaunchFallback(null);
    try {
      const channelProviderConfigured = Boolean(
        providers.find(p => p.channel === sendForm.channel)?.configured
      );
      const shouldUseDeviceHandoff =
        !saveAsDraft &&
        !sendForm.scheduledFor &&
        policy.deviceAssistedEnabled &&
        policy.approvedChannels.includes(sendForm.channel) &&
        !(useOptionalProvider && policy.providerDeliveryEnabled && channelProviderConfigured);

      if (shouldUseDeviceHandoff) {
        const prepared = await commsApi.prepareDeviceHandoff({
          channel: sendForm.channel,
          recipient: sendForm.recipient.trim(),
          cc: sendForm.channel === 'email' ? sendForm.cc.trim() || null : null,
          subject: sendForm.channel === 'email' ? sendForm.subject.trim() || null : null,
          body: sendForm.body.trim(),
          category: sendForm.category,
          customerId: sendForm.customerId ? Number(sendForm.customerId) : null,
          platform: devicePlatform,
          aiGenerated: aiMeta.aiGenerated,
          aiRequestRef: aiMeta.ref,
        });
        let opened = false;
        try {
          if (sendForm.channel === 'email') {
            const a = window.document.createElement('a');
            a.href = prepared.handoff.url;
            a.click();
            opened = true;
          } else {
            const win = window.open(prepared.handoff.url, '_blank', 'noopener,noreferrer');
            opened = Boolean(win);
          }
        } catch {
          opened = false;
        }
        await commsApi.recordHandoffEvent(prepared.message.id, {
          action: 'handed_off',
          detail: `Opened device ${sendForm.channel} app from Communications Inbox (manual send required)`,
          platform: devicePlatform,
        });
        setActiveHandoffMsgId(prepared.message.id);
        const fallbackRecipient = sendForm.recipient.trim();
        const fallbackBody = sendForm.body.trim();
        const fallbackChannel = sendForm.channel;
        if (!opened) {
          setLastLaunchFallback({
            messageId: prepared.message.id,
            channel: fallbackChannel,
            url: prepared.handoff.url,
            recipient: fallbackRecipient,
            body: fallbackBody,
            reason:
              prepared.handoff.warning ||
              `Your browser blocked automatic launch of ${fallbackChannel}. Use the link below or copy manually.`,
          });
        } else if (prepared.handoff.warning) {
          setLastLaunchFallback({
            messageId: prepared.message.id,
            channel: fallbackChannel,
            url: prepared.handoff.url,
            recipient: fallbackRecipient,
            body: fallbackBody,
            reason: prepared.handoff.warning,
          });
        }
        triggerShortcutNotice(
          `Handed off to device ${sendForm.channel} app — review, press Send, then click Confirm Sent in the message list.`
        );
        setSendForm(prev => ({ ...prev, recipient: '', cc: '', subject: '', body: '', scheduledFor: '' }));
        setAiMeta({ aiGenerated: false, ref: null });
        setAiWarnings([]);
        await load();
        return;
      }

      const isDirectWhatsApp =
        !saveAsDraft &&
        !sendForm.scheduledFor &&
        sendForm.channel === 'whatsapp' &&
        !sendForm.customerId &&
        !channelProviderConfigured;

      if (isDirectWhatsApp) {
        const result = await deliverViaWhatsApp({
          sourceModule: 'communications_inbox',
          recipientPhone: sendForm.recipient.trim(),
          countryContext,
          message: sendForm.body.trim(),
          syncCommunicationsInbox: true,
        });
        if (!result.ok) {
          if (result.whatsappUnavailable && result.whatsappUrl) {
            setLastLaunchFallback({
              messageId: result.delivery?.communicationMessageId ?? null,
              channel: 'whatsapp',
              url: result.whatsappUrl,
              recipient: sendForm.recipient.trim(),
              body: sendForm.body.trim(),
              reason: result.errorMessage || 'Unable to open WhatsApp automatically.',
            });
          }
          triggerShortcutNotice(result.errorMessage || 'Message not sent', 'error');
          await load();
          return;
        }
        triggerShortcutNotice('Conversation opened — confirm once message is sent.');
        setSendForm(prev => ({ ...prev, recipient: '', cc: '', subject: '', body: '', scheduledFor: '' }));
        await load();
        return;
      }

      const res = await commsApi.send({
        channel: sendForm.channel,
        recipient: sendForm.recipient.trim(),
        subject: sendForm.channel === 'email' ? sendForm.subject.trim() || null : null,
        body: sendForm.body.trim(),
        category: sendForm.category,
        customerId: sendForm.customerId ? Number(sendForm.customerId) : null,
        scheduledFor: sendForm.scheduledFor ? new Date(sendForm.scheduledFor).toISOString() : null,
        status: saveAsDraft ? 'draft' : 'queued',
        aiGenerated: aiMeta.aiGenerated,
        aiRequestRef: aiMeta.ref,
      });
      const st = res.message.status;
      if (st === 'failed') {
        triggerShortcutNotice(`Message not sent: ${res.message.error || 'failed'}`, 'error');
      } else {
        triggerShortcutNotice(`Message ${formatMessageStatusLabel(st)}`);
      }
      setSendForm(prev => ({ ...prev, recipient: '', cc: '', subject: '', body: '', scheduledFor: '' }));
      setAiMeta({ aiGenerated: false, ref: null });
      setAiWarnings([]);
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Send failed', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleRowState = async (
    id: number,
    status: 'user_confirmed_sent' | 'unknown' | 'cancelled' | 'handed_off',
    failureReason?: string
  ) => {
    setRowBusyId(id);
    try {
      await commsApi.recordHandoffEvent(id, {
        action: status,
        detail: failureReason || null,
        platform: devicePlatform,
      });
      if (activeHandoffMsgId === id) setActiveHandoffMsgId(null);
      triggerShortcutNotice(
        status === 'user_confirmed_sent'
          ? 'Recorded as Sent by Employee (not provider delivery evidence)'
          : status === 'unknown'
          ? 'Recorded as Unknown outcome'
          : status === 'cancelled'
          ? 'Marked cancelled'
          : 'Status updated'
      );
      await load();
      if (selectedDetail?.message.id === id) await openDetail(id);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Unable to update message state', 'error');
    } finally {
      setRowBusyId(null);
    }
  };

  const handleRetry = async (id: number) => {
    setRowBusyId(id);
    try {
      const res = await commsApi.retryMessage(id);
      triggerShortcutNotice(`Retry result: ${res.message.status}`, res.message.status === 'failed' ? 'error' : 'success');
      await load();
      if (selectedDetail?.message.id === id) await openDetail(id);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Retry failed', 'error');
    } finally {
      setRowBusyId(null);
    }
  };

  const handleReply = async () => {
    if (!selectedDetail || !replyBody.trim()) return;
    setReplyBusy(true);
    try {
      const orig = selectedDetail.message;
      await commsApi.send({
        channel: orig.channel,
        recipient: orig.direction === 'inbound' ? orig.sender || orig.recipient : orig.recipient,
        subject: orig.subject ? `Re: ${orig.subject}` : null,
        body: replyBody.trim(),
        category: (orig.category || 'operational') as any,
        purpose: 'reply',
        customerId: orig.customerId ?? null,
        contactId: orig.contactId ?? null,
        parentMessageId: orig.id,
      });
      setReplyBody('');
      triggerShortcutNotice('Reply queued in Communication Engine');
      await openDetail(orig.id);
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Reply failed', 'error');
    } finally {
      setReplyBusy(false);
    }
  };

  const handleAnalyzeMessage = async () => {
    if (!selectedDetail) return;
    setAiBusy(true);
    try {
      const res = await commsApi.aiAnalyzeMessage(selectedDetail.message.id);
      setAiAnalysis(res);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Analysis failed', 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const handleSuggestReply = async () => {
    if (!selectedDetail) return;
    setAiBusy(true);
    setAiReplyWarning([]);
    try {
      const res = await commsApi.aiSuggestReply(selectedDetail.message.id, aiTone);
      setReplyBody(res.reply);
      if (res.needsHumanInvestigation) {
        setAiReplyWarning(res.investigationNotes || ['Verify unconfirmed details before sending.']);
      }
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Reply suggestion failed', 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const handleResolveAmbiguous = async () => {
    if (!selectedDetail || !matchCustomerId) return;
    try {
      await commsApi.resolveInboundCustomer(selectedDetail.message.id, Number(matchCustomerId));
      triggerShortcutNotice('Customer linked safely');
      await openDetail(selectedDetail.message.id);
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to link customer', 'error');
    }
  };

  const addTemplate = async () => {
    if (!templateForm.name.trim() || !templateForm.body.trim()) {
      triggerShortcutNotice('Template name and body are required', 'error');
      return;
    }
    try {
      await commsApi.createTemplate(templateForm);
      setTemplateForm({ name: '', channel: 'whatsapp', category: 'transactional', purpose: 'general', subject: '', body: '' });
      triggerShortcutNotice('Template saved');
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save template', 'error');
    }
  };

  const addSuppression = async () => {
    if (!suppForm.recipient.trim()) {
      triggerShortcutNotice('Recipient is required', 'error');
      return;
    }
    try {
      await commsApi.createSuppression(suppForm);
      setSuppForm({ channel: 'whatsapp', recipient: '', reason: '' });
      triggerShortcutNotice('Recipient suppressed');
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to suppress recipient', 'error');
    }
  };

  const removeSuppression = async (id: number) => {
    try {
      await commsApi.removeSuppression(id);
      triggerShortcutNotice('Suppression removed');
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to remove suppression', 'error');
    }
  };

  const saveTxnDefaults = async () => {
    setTxnSaving(true);
    try {
      await commsApi.saveTransactionSettings(txnSettings);
      triggerShortcutNotice('Transaction communication defaults saved');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save defaults', 'error');
    } finally {
      setTxnSaving(false);
    }
  };

  const savePolicy = async () => {
    setPolicySaving(true);
    try {
      const res = await commsApi.savePolicy(policy);
      setPolicy(res.policy);
      triggerShortcutNotice('Company communication policy saved');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save policy (requires company settings permission)', 'error');
    } finally {
      setPolicySaving(false);
    }
  };

  const statusTone = (status: string) =>
    status === 'sent' || status === 'delivered' || status === 'read' || status === 'user_confirmed_sent'
      ? 'success'
      : status === 'failed' || status === 'undelivered'
      ? 'danger'
      : status === 'queued' ||
        status === 'sending' ||
        status === 'whatsapp_opened' ||
        status === 'handed_off' ||
        status === 'prepared' ||
        status === 'unknown'
      ? 'warning'
      : 'neutral';

  return (
    <PageShell>
      <PageHeader
        title="Communications Inbox"
        subtitle="Unified messaging workspace for Email, WhatsApp, and SMS with delivery tracking, reminders, and activity log."
        icon={<Megaphone className="h-4 w-4" strokeWidth={1.75} />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={load}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} />}
          >
            Refresh
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-white/10 dark:bg-white/[0.03]">
        <span className="font-semibold text-slate-600 dark:text-slate-300">Delivery mode:</span>
        <StatusBadge tone={policy.defaultDeliveryMode === 'device_assisted' ? 'success' : 'info'}>
          {policy.defaultDeliveryMode === 'device_assisted'
            ? 'Device-Assisted (Default)'
            : 'Server Provider (Default)'}
        </StatusBadge>
        {providers.length > 0 && (
          <>
            <span className="ml-2 font-semibold text-slate-600 dark:text-slate-300">Optional providers:</span>
            {providers.map(p => {
              const chLabel =
                p.label ||
                (p.channel === 'email'
                  ? 'Email (SMTP)'
                  : p.channel === 'whatsapp'
                  ? 'WhatsApp (Twilio)'
                  : 'SMS (Twilio)');
              return (
                <StatusBadge key={p.channel} tone={p.configured ? 'success' : 'neutral'}>
                  {chLabel}: {p.configured ? 'Configured' : 'Not configured'}
                </StatusBadge>
              );
            })}
          </>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Messages"
          value={costs?.totalMessages ?? messages.length}
          hint={`${messages.filter(m => m.status === 'delivered' || m.status === 'read').length} delivered`}
          icon={<MessageSquare className="h-4 w-4" />}
          tone="blue"
        />
        <StatCard
          label="Provider cost"
          value={formatCurrency(Number(costs?.totalCost || 0), currency)}
          hint="SMS and WhatsApp usage"
          icon={<Coins className="h-4 w-4" />}
          tone="emerald"
        />
        <StatCard
          label="Suppressed"
          value={suppressions.length}
          hint={`${consents.filter(c => c.status === 'withdrawn').length} withdrawn consents`}
          icon={<Ban className="h-4 w-4" />}
          tone="rose"
        />
      </div>

      <Tabs<Tab>
        ariaLabel="Communications sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'inbox', label: 'Inbox', icon: <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.75} /> },
          { id: 'templates', label: 'Templates', icon: <FileText className="h-3.5 w-3.5" strokeWidth={1.75} /> },
          { id: 'suppressions', label: 'Suppressions', icon: <Ban className="h-3.5 w-3.5" strokeWidth={1.75} /> },
          { id: 'reminders', label: 'Reminders', icon: <Bell className="h-3.5 w-3.5" strokeWidth={1.75} /> },
          { id: 'activity', label: 'Activity Log', icon: <Activity className="h-3.5 w-3.5" strokeWidth={1.75} /> },
          { id: 'defaults', label: 'Txn Defaults', icon: <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} /> },
        ]}
      />

      <ContentReveal
        loading={loading && messages.length === 0 && templates.length === 0 && suppressions.length === 0}
        fallback={<LoadingState label="Loading communications..." rows={5} />}
        revealKey={tab}
      >
        <>
          {tab === 'inbox' && (
            <Panel
              title="Send & manage messages"
              description="Unconfigured providers fail honestly and never simulate delivery. Sent and Delivered are tracked separately."
              icon={<Send className="h-4 w-4 text-emerald-600" />}
            >
              <div className="grid gap-3 sm:grid-cols-4">
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Channel</span>
                  <select
                    value={sendForm.channel}
                    onChange={e => setSendForm({ ...sendForm, channel: e.target.value as any })}
                    className="mt-1 app-input"
                  >
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                    <option value="email">Email</option>
                  </select>
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Category</span>
                  <select
                    value={sendForm.category}
                    onChange={e => setSendForm({ ...sendForm, category: e.target.value as any })}
                    className="mt-1 app-input"
                  >
                    <option value="operational">Operational</option>
                    <option value="transactional">Transactional</option>
                    <option value="marketing">Marketing (consent required)</option>
                    <option value="internal">Internal</option>
                  </select>
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Customer (optional)</span>
                  <select
                    value={sendForm.customerId}
                    onChange={e => {
                      const cid = e.target.value;
                      const c = customers.find(x => String(x.id) === cid);
                      setSendForm(prev => ({
                        ...prev,
                        customerId: cid,
                        recipient: c
                          ? prev.channel === 'email'
                            ? c.email || prev.recipient
                            : c.phone || prev.recipient
                          : prev.recipient,
                      }));
                    }}
                    className="mt-1 app-input"
                  >
                    <option value="">— Any —</option>
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.companyName || c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Recipient</span>
                  <input
                    value={sendForm.recipient}
                    onChange={e => setSendForm({ ...sendForm, recipient: e.target.value })}
                    placeholder={sendForm.channel === 'email' ? 'billing@customer.com' : `+${countryContext.callingCode || '265'}…`}
                    className="mt-1 app-input"
                  />
                  {phonePreview && sendForm.recipient.trim() && (
                    <span
                      className={`mt-1 block text-2xs ${
                        phonePreview.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {phonePreview.ok ? `International: ${phonePreview.e164}` : phonePreview.reason}
                    </span>
                  )}
                </label>
              </div>

              {sendForm.channel === 'email' && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <input
                    value={sendForm.subject}
                    onChange={e => setSendForm({ ...sendForm, subject: e.target.value })}
                    placeholder="Email subject"
                    className="app-input text-xs"
                  />
                  <input
                    value={sendForm.cc}
                    onChange={e => setSendForm({ ...sendForm, cc: e.target.value })}
                    placeholder="CC (optional, comma-separated)"
                    className="app-input text-xs"
                  />
                </div>
              )}

              {sendForm.channel === 'sms' && sendForm.body.trim().length > 0 && (
                (() => {
                  const seg = estimateSmsSegments(sendForm.body);
                  return seg.segments > 1 ? (
                    <div className="mt-1.5 text-2xs text-amber-700 dark:text-amber-300">
                      SMS estimate: {seg.chars} chars ≈ <strong>{seg.segments} segments</strong> ({seg.encoding.toUpperCase()}).
                    </div>
                  ) : null;
                })()
              )}

              <div className="mt-2 grid gap-2 sm:grid-cols-4">
                <div className="sm:col-span-3">
                  <textarea
                    rows={2}
                    value={sendForm.body}
                    onChange={e => setSendForm({ ...sendForm, body: e.target.value })}
                    placeholder="Write message or use AI Message Writer..."
                    className="app-input text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1">
                    <select
                      value={aiScenario}
                      onChange={e => setAiScenario(e.target.value)}
                      className="app-input py-1 text-2xs"
                    >
                      <option value="general_follow_up">Follow-up</option>
                      <option value="invoice_email">Invoice email</option>
                      <option value="payment_reminder">Payment reminder</option>
                      <option value="quotation_follow_up">Quote follow-up</option>
                      <option value="apology">Customer apology</option>
                      <option value="production_complete">Production ready</option>
                    </select>
                    <select
                      value={aiTone}
                      onChange={e => setAiTone(e.target.value)}
                      className="app-input py-1 text-2xs"
                    >
                      <option value="professional">Professional</option>
                      <option value="friendly">Friendly</option>
                      <option value="formal">Formal</option>
                      <option value="concise">Concise</option>
                      <option value="apologetic">Apologetic</option>
                      <option value="persuasive">Persuasive</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void handleAiDraft()}
                    className="btn btn-secondary w-full py-1 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {aiBusy ? 'Drafting…' : 'AI Draft'}
                  </button>
                </div>
              </div>

              {aiWarnings.length > 0 && (
                <InlineAlert tone="info">{aiWarnings.join(' ')}</InlineAlert>
              )}

              {lastLaunchFallback && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                  <span className="min-w-[200px] flex-1">{lastLaunchFallback.reason}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openWhatsAppConversation(lastLaunchFallback.url)}
                      className="btn btn-secondary py-1 text-xs"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Conversation Link
                    </button>
                    {lastLaunchFallback.body && (
                      <button
                        type="button"
                        onClick={() => {
                          if (copyInFlightRef.current.has('message')) return;
                          copyInFlightRef.current.add('message');
                          void performFallbackCopy({
                            kind: 'message',
                            channel: lastLaunchFallback.channel,
                            text: lastLaunchFallback.body,
                            messageId: lastLaunchFallback.messageId,
                            platform: devicePlatform,
                            writeClipboard: val =>
                              navigator.clipboard?.writeText
                                ? navigator.clipboard.writeText(val)
                                : Promise.reject(new Error('Clipboard unavailable')),
                            recordEvent: (msgId, payload) => commsApi.recordHandoffEvent(msgId, payload),
                          })
                            .then(res => {
                              if (res.ok) {
                                setCopiedFallbackKind('message');
                                triggerShortcutNotice('Message copied to clipboard');
                                window.setTimeout(() => setCopiedFallbackKind(prev => (prev === 'message' ? null : prev)), 1800);
                              } else {
                                triggerShortcutNotice('Unable to copy message', 'error');
                              }
                            })
                            .finally(() => copyInFlightRef.current.delete('message'));
                        }}
                        className="btn btn-secondary py-1 text-xs"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {copiedFallbackKind === 'message' ? 'Copied message' : 'Copy message'}
                      </button>
                    )}
                    {lastLaunchFallback.recipient && (
                      <button
                        type="button"
                        onClick={() => {
                          if (copyInFlightRef.current.has('recipient')) return;
                          copyInFlightRef.current.add('recipient');
                          void performFallbackCopy({
                            kind: 'recipient',
                            channel: lastLaunchFallback.channel,
                            text: lastLaunchFallback.recipient,
                            messageId: lastLaunchFallback.messageId,
                            platform: devicePlatform,
                            writeClipboard: val =>
                              navigator.clipboard?.writeText
                                ? navigator.clipboard.writeText(val)
                                : Promise.reject(new Error('Clipboard unavailable')),
                            recordEvent: (msgId, payload) => commsApi.recordHandoffEvent(msgId, payload),
                          })
                            .then(res => {
                              if (res.ok) {
                                setCopiedFallbackKind('recipient');
                                triggerShortcutNotice('Recipient copied to clipboard');
                                window.setTimeout(() => setCopiedFallbackKind(prev => (prev === 'recipient' ? null : prev)), 1800);
                              } else {
                                triggerShortcutNotice('Unable to copy recipient', 'error');
                              }
                            })
                            .finally(() => copyInFlightRef.current.delete('recipient'));
                        }}
                        className="btn btn-secondary py-1 text-xs"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {copiedFallbackKind === 'recipient' ? 'Copied recipient' : 'Copy recipient'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (copyInFlightRef.current.has('handoff_url')) return;
                        copyInFlightRef.current.add('handoff_url');
                        void performFallbackCopy({
                          kind: 'handoff_url',
                          channel: lastLaunchFallback.channel,
                          text: lastLaunchFallback.url,
                          messageId: lastLaunchFallback.messageId,
                          platform: devicePlatform,
                          writeClipboard: val =>
                            navigator.clipboard?.writeText
                              ? navigator.clipboard.writeText(val)
                              : Promise.reject(new Error('Clipboard unavailable')),
                          recordEvent: (msgId, payload) => commsApi.recordHandoffEvent(msgId, payload),
                        })
                          .then(res => {
                            if (res.ok) {
                              setCopiedFallbackKind('handoff_url');
                              triggerShortcutNotice('Fallback link copied to clipboard');
                              window.setTimeout(() => setCopiedFallbackKind(prev => (prev === 'handoff_url' ? null : prev)), 1800);
                            } else {
                              triggerShortcutNotice('Unable to copy fallback link', 'error');
                            }
                          })
                          .finally(() => copyInFlightRef.current.delete('handoff_url'));
                      }}
                      className="btn btn-secondary py-1 text-xs"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {copiedFallbackKind === 'handoff_url' ? 'Copied link' : 'Copy link'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setLastLaunchFallback(null)}
                      className="btn btn-secondary py-1 px-1.5 text-xs"
                      aria-label="Dismiss fallback banner"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <CalendarClock className="h-4 w-4 text-slate-400" />
                    <input
                      type="datetime-local"
                      value={sendForm.scheduledFor}
                      onChange={e => setSendForm({ ...sendForm, scheduledFor: e.target.value })}
                      className="app-input w-auto py-1 text-2xs"
                      aria-label="Schedule send time"
                    />
                  </div>
                  {policy.providerDeliveryEnabled &&
                    Boolean(providers.find(p => p.channel === sendForm.channel)?.configured) && (
                      <label className="inline-flex items-center gap-1.5 text-2xs text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={useOptionalProvider}
                          onChange={e => setUseOptionalProvider(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        Use optional server provider
                      </label>
                    )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void send(true)}
                    disabled={sending}
                    className="btn btn-secondary"
                  >
                    Save draft
                  </button>
                  <button
                    type="button"
                    onClick={() => void send(false)}
                    disabled={sending}
                    className="btn btn-primary"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {sending
                      ? 'Preparing…'
                      : sendForm.scheduledFor
                      ? 'Schedule'
                      : useOptionalProvider &&
                        policy.providerDeliveryEnabled &&
                        providers.find(p => p.channel === sendForm.channel)?.configured
                      ? 'Send via provider'
                      : `Open in ${sendForm.channel}`}
                  </button>
                </div>
              </div>
              {!sendForm.scheduledFor && policy.deviceAssistedEnabled && !useOptionalProvider && (
                <p className="mt-2 text-2xs text-slate-500 dark:text-slate-400">
                  Device-assisted mode opens your device&apos;s {sendForm.channel} app for manual review and sending — content leaves Prime ERP and nothing is auto-sent.
                  {sendForm.channel === 'email' ? ' PDF attachments must be added manually in your email app.' : ''}
                </p>
              )}

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4 dark:border-white/10">
                <div className="flex flex-wrap gap-1.5">
                  {SECTIONS.map(s => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSection(s.id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        section === s.id
                          ? 'bg-brand-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={channelFilter}
                    onChange={e => setChannelFilter(e.target.value)}
                    className="app-input w-auto py-1 text-xs"
                  >
                    <option value="">All channels</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                    <option value="email">Email</option>
                  </select>
                  <select
                    value={categoryFilter}
                    onChange={e => setCategoryFilter(e.target.value)}
                    className="app-input w-auto py-1 text-xs"
                  >
                    <option value="">All categories</option>
                    <option value="transactional">Transactional</option>
                    <option value="operational">Operational</option>
                    <option value="marketing">Marketing</option>
                    <option value="internal">Internal</option>
                  </select>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="Search..."
                      className="app-input py-1 pl-8 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-4">
                {messages.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">No messages match this view.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Dir / Channel</th>
                          <th>Customer / Recipient</th>
                          <th>Message</th>
                          <th>Status</th>
                          <th className="text-right">When &amp; Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {messages.map(m => (
                          <tr
                            key={m.id}
                            className="cursor-pointer hover:bg-slate-50/70 dark:hover:bg-white/[0.03]"
                            onClick={() => void openDetail(m.id)}
                          >
                            <td>
                              <div className="flex flex-wrap items-center gap-1">
                                <StatusBadge tone={m.direction === 'inbound' ? 'success' : 'neutral'}>
                                  {m.direction === 'inbound' ? 'IN' : 'OUT'}
                                </StatusBadge>
                                <StatusBadge tone="info">{m.channel}</StatusBadge>
                              </div>
                              {m.matchingStatus === 'ambiguous' && (
                                <div className="mt-1 inline-flex items-center gap-1 text-2xs font-semibold text-amber-600">
                                  <AlertTriangle className="h-3 w-3" /> Ambiguous match
                                </div>
                              )}
                            </td>
                            <td>
                              <div className="text-xs font-medium text-slate-900 dark:text-white">
                                {m.customerName || '—'}
                              </div>
                              <div className="font-mono text-2xs text-slate-500">
                                {m.direction === 'inbound' ? m.sender || m.recipient : m.recipient}
                              </div>
                            </td>
                            <td className="max-w-[320px] text-xs">
                              {m.subject && <div className="font-semibold truncate">{m.subject}</div>}
                              <div className="truncate text-slate-600 dark:text-slate-300">{m.body}</div>
                              <div className="mt-0.5 flex flex-wrap gap-2 text-2xs text-slate-400">
                                {m.category && <span>{m.category}</span>}
                                {m.relatedEntityType && m.relatedEntityId && (
                                  <span>{m.relatedEntityType}#{m.relatedEntityId}</span>
                                )}
                                {m.aiGenerated && <span className="text-amber-600">AI-assisted draft</span>}
                              </div>
                            </td>
                            <td>
                              <div className="flex flex-wrap items-center gap-1">
                                <StatusBadge tone={statusTone(m.status)}>
                                  {formatMessageStatusLabel(m.status)}
                                </StatusBadge>
                                {m.deliveryMode && m.deliveryMode !== 'unspecified' && (
                                  <StatusBadge tone={m.deliveryMode === 'device_assisted' ? 'info' : 'neutral'}>
                                    {formatDeliveryModeLabel(m.deliveryMode)}
                                  </StatusBadge>
                                )}
                              </div>
                              {m.error && <div className="text-2xs text-rose-500">{m.error}</div>}
                              {m.scheduledFor && m.status === 'queued' && (
                                <div className="text-2xs text-amber-600">
                                  Scheduled {new Date(m.scheduledFor).toLocaleString()}
                                </div>
                              )}
                            </td>
                            <td
                              className="whitespace-nowrap text-right text-xs text-slate-500"
                              onClick={e => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <span>{m.confirmedSentAt ? new Date(m.confirmedSentAt).toLocaleString() : m.sentAt ? new Date(m.sentAt).toLocaleString() : new Date(m.createdAt).toLocaleDateString()}</span>
                                {(m.status === 'failed' || m.status === 'undelivered') && (
                                  <button
                                    type="button"
                                    disabled={rowBusyId === m.id}
                                    onClick={() => void handleRetry(m.id)}
                                    className="btn btn-secondary px-2 py-1 text-2xs"
                                  >
                                    <RotateCcw className="h-3 w-3" /> Retry
                                  </button>
                                )}
                                {(m.status === 'whatsapp_opened' || m.status === 'handed_off' || (m.status === 'queued' && m.deliveryMode === 'device_assisted')) && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={rowBusyId === m.id}
                                      onClick={() => void handleRowState(m.id, 'user_confirmed_sent')}
                                      className="btn btn-primary px-2 py-1 text-2xs"
                                      title="Mark as sent by employee (not provider delivery evidence)"
                                    >
                                      <Check className="h-3 w-3" /> Confirm Sent
                                    </button>
                                    <button
                                      type="button"
                                      disabled={rowBusyId === m.id}
                                      onClick={() => void handleRowState(m.id, 'unknown', 'Outcome unconfirmed')}
                                      className="btn btn-secondary px-2 py-1 text-2xs"
                                      title="Mark outcome as Unknown"
                                    >
                                      Unknown
                                    </button>
                                    <button
                                      type="button"
                                      disabled={rowBusyId === m.id}
                                      onClick={() => void handleRowState(m.id, 'cancelled', 'User cancelled')}
                                      className="btn btn-secondary px-2 py-1 text-2xs"
                                      title="Cancel handoff"
                                    >
                                      <X className="h-3 w-3" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Panel>
          )}

          {tab === 'templates' && (
            <Panel
              title="Templates"
              description="Reusable communication templates with category and purpose mapping."
              icon={<FileText className="h-4 w-4 text-brand-600" />}
            >
              <div className="grid gap-3 sm:grid-cols-4">
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Name</span>
                  <input
                    value={templateForm.name}
                    onChange={e => setTemplateForm({ ...templateForm, name: e.target.value })}
                    className="mt-1 app-input"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Channel</span>
                  <select
                    value={templateForm.channel}
                    onChange={e => setTemplateForm({ ...templateForm, channel: e.target.value })}
                    className="mt-1 app-input"
                  >
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                    <option value="email">Email</option>
                  </select>
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Category</span>
                  <select
                    value={templateForm.category}
                    onChange={e => setTemplateForm({ ...templateForm, category: e.target.value })}
                    className="mt-1 app-input"
                  >
                    <option value="transactional">Transactional</option>
                    <option value="operational">Operational</option>
                    <option value="marketing">Marketing</option>
                    <option value="internal">Internal</option>
                  </select>
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Purpose</span>
                  <input
                    value={templateForm.purpose}
                    onChange={e => setTemplateForm({ ...templateForm, purpose: e.target.value })}
                    className="mt-1 app-input"
                    placeholder="e.g. send_invoice"
                  />
                </label>
                <label className="block text-xs sm:col-span-4">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Body</span>
                  <textarea
                    rows={2}
                    value={templateForm.body}
                    onChange={e => setTemplateForm({ ...templateForm, body: e.target.value })}
                    className="mt-1 app-input"
                    placeholder="Use {{customerName}}, {{docNumber}}, {{amount}}, {{companyName}}"
                  />
                </label>
              </div>
              <div className="mt-3 flex justify-end">
                <button type="button" onClick={addTemplate} className="btn btn-primary">
                  <Plus className="h-3.5 w-3.5" /> Add template
                </button>
              </div>
              <div className="mt-4 overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Channel</th>
                      <th>Category / Purpose</th>
                      <th>Body</th>
                    </tr>
                  </thead>
                  <tbody>
                    {templates.map(t => (
                      <tr key={t.id}>
                        <td className="font-medium">{t.name}</td>
                        <td><StatusBadge tone="info">{t.channel}</StatusBadge></td>
                        <td className="text-2xs text-slate-500">{t.category || 'operational'} / {t.purpose || 'general'}</td>
                        <td className="max-w-[420px] truncate text-xs text-slate-500">{t.body}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}

          {tab === 'suppressions' && (
            <div className="space-y-4">
              <Panel
                title="Suppress a recipient"
                description="Suppressed recipients never receive outbound messages on the selected channel."
                icon={<Ban className="h-4 w-4 text-rose-600" />}
              >
                <div className="grid gap-3 sm:grid-cols-4">
                  <label className="block text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Channel</span>
                    <select
                      value={suppForm.channel}
                      onChange={e => setSuppForm({ ...suppForm, channel: e.target.value })}
                      className="mt-1 app-input"
                    >
                      <option value="whatsapp">WhatsApp</option>
                      <option value="sms">SMS</option>
                      <option value="email">Email</option>
                    </select>
                  </label>
                  <label className="block text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Recipient</span>
                    <input
                      value={suppForm.recipient}
                      onChange={e => setSuppForm({ ...suppForm, recipient: e.target.value })}
                      className="mt-1 app-input"
                    />
                  </label>
                  <label className="block text-xs sm:col-span-2">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Reason</span>
                    <input
                      value={suppForm.reason}
                      onChange={e => setSuppForm({ ...suppForm, reason: e.target.value })}
                      className="mt-1 app-input"
                    />
                  </label>
                </div>
                <div className="mt-3 flex justify-end">
                  <button type="button" onClick={addSuppression} className="btn btn-danger">
                    <Ban className="h-3.5 w-3.5" /> Suppress
                  </button>
                </div>
              </Panel>

              <Panel title="Suppression list" icon={<Ban className="h-4 w-4 text-rose-600" />}>
                {suppressions.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">No suppressed recipients.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Channel</th>
                          <th>Recipient</th>
                          <th>Reason</th>
                          <th className="text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {suppressions.map(s => (
                          <tr key={s.id}>
                            <td><StatusBadge tone="neutral">{s.channel}</StatusBadge></td>
                            <td className="font-mono text-xs">{s.recipient}</td>
                            <td className="text-xs text-slate-500">{s.reason || '—'}</td>
                            <td className="text-right">
                              <button
                                type="button"
                                onClick={() => void removeSuppression(s.id)}
                                className="rounded p-1 text-slate-400 hover:text-rose-600"
                                title="Remove suppression"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          )}

          {tab === 'reminders' && <RemindersFollowUpsPanel />}
          {tab === 'activity' && <ActivityLogPanel />}

          {tab === 'defaults' && (
            <div className="space-y-4">
              <Panel
                title="Company communication policy"
                description="Control Mode A (device-assisted default) and optional Mode B (server-side SMTP/Twilio). Changes require company settings write permission."
                icon={<Settings2 className="h-4 w-4 text-brand-600" />}
                actions={
                  <Button variant="primary" size="sm" onClick={savePolicy} disabled={policySaving}>
                    {policySaving ? 'Saving…' : 'Save policy'}
                  </Button>
                }
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={policy.deviceAssistedEnabled}
                      onChange={e =>
                        setPolicy(prev => ({ ...prev, deviceAssistedEnabled: e.target.checked }))
                      }
                      className="mt-0.5 rounded border-slate-300"
                    />
                    <span>
                      <strong>Enable device-assisted messaging (Mode A)</strong>
                      <span className="block text-2xs text-slate-500">
                        Opens WhatsApp, SMS, or Email on employee devices with manual review &amp; send.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={policy.providerDeliveryEnabled}
                      onChange={e =>
                        setPolicy(prev => ({ ...prev, providerDeliveryEnabled: e.target.checked }))
                      }
                      className="mt-0.5 rounded border-slate-300"
                    />
                    <span>
                      <strong>Allow optional server-side providers (Mode B)</strong>
                      <span className="block text-2xs text-slate-500">
                        Enables SMTP/Twilio dispatch when credentials are configured on the server.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={policy.allowPersonalDevice}
                      onChange={e =>
                        setPolicy(prev => ({ ...prev, allowPersonalDevice: e.target.checked }))
                      }
                      className="mt-0.5 rounded border-slate-300"
                    />
                    <span>
                      <strong>Allow approved personal devices</strong>
                      <span className="block text-2xs text-slate-500">
                        Uncheck to instruct staff to send only from company-managed phones/accounts.
                      </span>
                    </span>
                  </label>
                  <div className="space-y-1">
                    <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Approved device-assisted channels
                    </span>
                    <div className="flex flex-wrap gap-3 text-xs">
                      {(['whatsapp', 'sms', 'email'] as const).map(ch => (
                        <label key={ch} className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={policy.approvedChannels.includes(ch)}
                            onChange={e => {
                              setPolicy(prev => {
                                const next = e.target.checked
                                  ? Array.from(new Set([...prev.approvedChannels, ch]))
                                  : prev.approvedChannels.filter(x => x !== ch);
                                return { ...prev, approvedChannels: next };
                              });
                            }}
                            className="rounded border-slate-300"
                          />
                          {ch === 'whatsapp' ? 'WhatsApp' : ch === 'sms' ? 'SMS' : 'Email'}
                        </label>
                      ))}
                    </div>
                  </div>
                  <FormField label="Default delivery mode">
                    <select
                      value={policy.defaultDeliveryMode}
                      onChange={e =>
                        setPolicy(prev => ({
                          ...prev,
                          defaultDeliveryMode: e.target.value as 'device_assisted' | 'provider',
                        }))
                      }
                      className="app-input text-xs"
                    >
                      <option value="device_assisted">Device-Assisted (Default)</option>
                      <option value="provider">Server-Side Provider (Optional)</option>
                    </select>
                  </FormField>
                  <FormField label="Stale handoff expiry (minutes, 5–1,440)">
                    <input
                      type="number"
                      min={5}
                      max={1440}
                      value={policy.handoffExpiryMinutes}
                      onChange={e =>
                        setPolicy(prev => ({
                          ...prev,
                          handoffExpiryMinutes: Math.min(1440, Math.max(5, Number(e.target.value) || 60)),
                        }))
                      }
                      className="app-input text-xs"
                    />
                  </FormField>
                  <div className="sm:col-span-2">
                    <FormField label="Approved account & device policy note (shown to staff)">
                      <textarea
                        rows={2}
                        value={policy.approvedAccountPolicyNote}
                        onChange={e =>
                          setPolicy(prev => ({ ...prev, approvedAccountPolicyNote: e.target.value }))
                        }
                        className="app-input text-xs"
                        placeholder="e.g., Use only company-issued WhatsApp Business and email accounts."
                      />
                    </FormField>
                  </div>
                </div>
              </Panel>

              <Panel
                title="Transaction communication defaults"
                description="Configure whether customer-facing transactions suggest & confirm, auto-send, or disable communications. Supplier bills and general journals are always excluded."
                icon={<Settings2 className="h-4 w-4 text-brand-600" />}
                actions={
                  <Button variant="primary" size="sm" onClick={saveTxnDefaults} disabled={txnSaving}>
                    {txnSaving ? 'Saving…' : 'Save defaults'}
                  </Button>
                }
              >
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Transaction type</th>
                        <th>Category</th>
                        <th>Default behavior</th>
                      </tr>
                    </thead>
                    <tbody>
                      {txnTypes.map(t => (
                        <tr key={t.key}>
                          <td className="font-medium">{t.label}</td>
                          <td><StatusBadge tone="neutral">{t.category}</StatusBadge></td>
                          <td>
                            <select
                              value={txnSettings[t.key] || 'suggest_and_confirm'}
                              onChange={e =>
                                setTxnSettings(prev => ({
                                  ...prev,
                                  [t.key]: e.target.value as 'suggest_and_confirm' | 'auto_send' | 'disabled',
                                }))
                              }
                              className="app-input w-auto text-xs"
                            >
                              <option value="suggest_and_confirm">Suggest &amp; confirm</option>
                              <option value="auto_send">Auto-send (when authorized)</option>
                              <option value="disabled">Disabled</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            </div>
          )}
        </>
      </ContentReveal>

      {(selectedDetail || detailLoading) && (
        <ModalShell
          open
          onClose={() => setSelectedDetail(null)}
          size="lg"
          titleId="comm-detail-title"
        >
          <ModalHeader
            title={
              selectedDetail
                ? `Message #${selectedDetail.message.id} (${selectedDetail.message.channel})`
                : 'Loading message…'
            }
            subtitle={
              selectedDetail
                ? `${selectedDetail.message.direction === 'inbound' ? 'Inbound from' : 'Outbound to'} ${
                    selectedDetail.message.direction === 'inbound'
                      ? selectedDetail.message.sender || selectedDetail.message.recipient
                      : selectedDetail.message.recipient
                  }`
                : ''
            }
            icon={<MessageSquare className="h-4 w-4" />}
            onClose={() => setSelectedDetail(null)}
          />
          {selectedDetail && (
            <div className="space-y-4 overflow-y-auto p-5">
              {selectedDetail.message.matchingStatus === 'ambiguous' && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-500/40 dark:bg-amber-500/10">
                  <div className="font-semibold text-amber-800 dark:text-amber-200">
                    Ambiguous inbound sender — human resolution required
                  </div>
                  <p className="mt-1 text-amber-700 dark:text-amber-300">
                    Multiple customers share this contact identifier ({(selectedDetail.message.candidateCustomerIds || []).join(', ')}). Select the correct account below:
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <select
                      value={matchCustomerId}
                      onChange={e => setMatchCustomerId(e.target.value)}
                      className="app-input text-xs"
                    >
                      <option value="">Select customer…</option>
                      {customers.map(c => (
                        <option key={c.id} value={c.id}>
                          #{c.id} — {c.companyName || c.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleResolveAmbiguous()}
                      className="btn btn-primary text-xs"
                    >
                      Link customer
                    </button>
                  </div>
                </div>
              )}

              <div className="surface p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusBadge tone={statusTone(selectedDetail.message.status)}>
                      {formatMessageStatusLabel(selectedDetail.message.status)}
                    </StatusBadge>
                    {selectedDetail.message.deliveryMode && selectedDetail.message.deliveryMode !== 'unspecified' && (
                      <StatusBadge tone={selectedDetail.message.deliveryMode === 'device_assisted' ? 'info' : 'neutral'}>
                        {formatDeliveryModeLabel(selectedDetail.message.deliveryMode)}
                      </StatusBadge>
                    )}
                    {selectedDetail.message.category && (
                      <StatusBadge tone="neutral">{selectedDetail.message.category}</StatusBadge>
                    )}
                    {selectedDetail.message.customerName && (
                      <span className="font-semibold">{selectedDetail.message.customerName}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleAnalyzeMessage()}
                      disabled={aiBusy}
                      className="btn btn-secondary px-2 py-1 text-2xs"
                    >
                      <Bot className="h-3 w-3" /> Analyze
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commsApi
                          .resolveMessage(selectedDetail.message.id, !selectedDetail.message.resolvedAt)
                          .then(() => openDetail(selectedDetail.message.id))
                      }
                      className="btn btn-secondary px-2 py-1 text-2xs"
                    >
                      {selectedDetail.message.resolvedAt ? 'Reopen' : 'Mark resolved'}
                    </button>
                  </div>
                </div>
                {selectedDetail.message.subject && (
                  <div className="mt-2 text-sm font-semibold">{selectedDetail.message.subject}</div>
                )}
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-800 dark:text-slate-100">
                  {selectedDetail.message.body}
                </p>
                {selectedDetail.message.error && (
                  <div className="mt-2 text-xs text-rose-600">Error: {selectedDetail.message.error}</div>
                )}
              </div>

              {aiAnalysis && (
                <div className="surface border-l-4 border-l-amber-400 p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
                    <Bot className="h-3.5 w-3.5 text-amber-600" />
                    Conversation Intelligence ({aiAnalysis.aiSource}) — original message unchanged
                    <StatusBadge tone={aiAnalysis.complaintDetected ? 'danger' : 'info'}>
                      {aiAnalysis.classification}
                    </StatusBadge>
                    <StatusBadge tone="neutral">Sentiment: {aiAnalysis.sentiment}</StatusBadge>
                  </div>
                  <p className="mt-1 text-slate-600 dark:text-slate-300">{aiAnalysis.summary}</p>
                  {aiAnalysis.suggestedNextActions?.length > 0 && (
                    <div className="mt-1 text-2xs text-slate-500">
                      Suggested next actions: {aiAnalysis.suggestedNextActions.join(' · ')}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Reply</span>
                  <button
                    type="button"
                    onClick={() => void handleSuggestReply()}
                    disabled={aiBusy}
                    className="btn btn-secondary px-2 py-1 text-2xs"
                  >
                    <Sparkles className="h-3 w-3" /> AI Suggest Reply
                  </button>
                </div>
                {aiReplyWarning.length > 0 && (
                  <InlineAlert tone="warning">{aiReplyWarning.join(' ')}</InlineAlert>
                )}
                <textarea
                  rows={3}
                  value={replyBody}
                  onChange={e => setReplyBody(e.target.value)}
                  className="app-input text-xs"
                  placeholder="Write a reply…"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={replyBusy || !replyBody.trim()}
                    onClick={() => void handleReply()}
                    className="btn btn-primary text-xs"
                  >
                    <Send className="h-3.5 w-3.5" /> {replyBusy ? 'Sending…' : 'Send reply'}
                  </button>
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Immutable delivery event history ({selectedDetail.events.length})
                </div>
                {selectedDetail.events.length === 0 ? (
                  <div className="text-2xs text-slate-400">No events recorded.</div>
                ) : (
                  <ul className="space-y-1 rounded-lg border border-slate-200 p-2.5 text-2xs dark:border-white/10">
                    {selectedDetail.events.map(ev => (
                      <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold">{ev.eventType}</span>
                          {ev.provider && <span className="ml-1 text-slate-400">({ev.provider})</span>}
                          {ev.detail && <span className="ml-2 text-slate-600 dark:text-slate-300">{ev.detail}</span>}
                        </div>
                        <span className="font-mono text-slate-400">
                          {new Date(ev.occurredAt).toLocaleString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
          <ModalFooter
            onCancel={() => setSelectedDetail(null)}
            onSubmit={
              selectedDetail && (selectedDetail.message.status === 'failed' || selectedDetail.message.status === 'undelivered')
                ? () => void handleRetry(selectedDetail.message.id)
                : undefined
            }
            submitLabel="Retry send"
          />
        </ModalShell>
      )}
    </PageShell>
  );
};