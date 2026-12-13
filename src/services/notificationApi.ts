import { requestJson } from './http';

export type NotificationCategory =
  | 'assessment'
  | 'contract'
  | 'payment'
  | 'billing'
  | 'inventory'
  | 'purchasing'
  | 'production'
  | 'delivery'
  | 'system';

export type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent';
export type NotificationChannel = 'internal' | 'whatsapp' | 'both';
export type NotificationStatus =
  | 'scheduled'
  | 'late_scheduled'
  | 'queued'
  | 'processing'
  | 'prepared'
  | 'sent'
  | 'delivered'
  | 'failed'
  | 'cancelled'
  | 'superseded'
  | 'skipped';

export type DeliveryStatus =
  | 'pending'
  | 'processing'
  | 'prepared'
  | 'opened'
  | 'user_confirmed_sent'
  | 'confirmed_delivered'
  | 'failed_retryable'
  | 'failed_permanent'
  | 'cancelled';

export interface DeliveryAttemptEntry {
  attempt: number;
  at: string;
  outcome: string;
  provider: string;
  providerRef?: string | null;
  errorCode?: string | null;
  errorReason?: string | null;
  nextRetryAt?: string | null;
}

export interface NotificationDeliveryItem {
  id: number;
  companyId: number;
  notificationId: number;
  channel: 'internal' | 'whatsapp';
  destination: string | null;
  destinationMasked: string | null;
  whatsappDeliveryId: number | null;
  communicationMessageId: number | null;
  deliveryMode: 'in_app' | 'twilio_api' | 'click_to_chat' | 'adapter';
  deliveryStatus: DeliveryStatus;
  confirmationStatus: string;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt: string | null;
  nextRetryAt: string | null;
  provider: string | null;
  providerRef: string | null;
  whatsappUrl: string | null;
  failureCode: string | null;
  failureReason: string | null;
  isPermanentFailure: boolean;
  attemptHistory: DeliveryAttemptEntry[];
  preparedAt: string | null;
  openedAt: string | null;
  userConfirmedSentAt: string | null;
  confirmedDeliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: number;
  companyId: number;
  ruleId: number | null;
  ruleKey: string | null;
  eventType: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  channel: NotificationChannel;
  title: string;
  message: string;
  recipientType: string;
  recipientUserId: number | null;
  recipientRole: string | null;
  recipientCustomerId: number | null;
  recipientContactId: number | null;
  recipientName: string | null;
  entityType: string | null;
  entityId: number | null;
  customerId: number | null;
  contractId: number | null;
  assessmentId: number | null;
  assessmentNumber: number | null;
  assessmentDate: string | null;
  scheduleVersion: number;
  dueDate: string | null;
  scheduledFor: string;
  timezone: string;
  status: NotificationStatus;
  lateReason: string | null;
  metadata: Record<string, unknown>;
  isRead: boolean;
  readAt: string | null;
  processedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  deliveries?: NotificationDeliveryItem[];
}

export interface NotificationRuleItem {
  id: number;
  companyId: number;
  ruleKey: string;
  eventType: string;
  name: string;
  description: string | null;
  category: NotificationCategory;
  priority: NotificationPriority;
  channel: NotificationChannel;
  offsetDays: number;
  sendTimeLocal: string;
  isEnabled: boolean;
  isSystemProtected: boolean;
  recipientStrategy: string;
  targetRoles: string[];
  templateTitle: string;
  templateBody: string;
  config: Record<string, unknown>;
  updatedAt: string;
}

export interface UnreadCounts {
  unread: number;
  failed: number;
  preparedWhatsApp: number;
}

export interface CustomerCommunicationHistoryItem {
  notificationId: number;
  deliveryId: number | null;
  purpose: string;
  eventType: string;
  category: NotificationCategory;
  channel: string;
  contractId: number | null;
  contractNumber: string | null;
  assessmentId: number | null;
  assessmentNumber: number | null;
  assessmentLabel: string | null;
  assessmentDate: string | null;
  recipientName: string | null;
  destinationMasked: string | null;
  notificationStatus: NotificationStatus;
  deliveryMode: string | null;
  deliveryStatus: DeliveryStatus | null;
  confirmationStatus: string | null;
  preparedAt: string | null;
  openedAt: string | null;
  userConfirmedSentAt: string | null;
  confirmedDeliveredAt: string | null;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt: string | null;
  nextRetryAt: string | null;
  failureCode: string | null;
  failureReason: string | null;
  isPermanentFailure: boolean;
  lateReason: string | null;
  whatsappUrl: string | null;
  attemptHistory: DeliveryAttemptEntry[];
  createdAt: string;
  scheduledFor: string;
}

export const NOTIFICATIONS_UPDATED_EVENT = 'pms:notifications-updated';

export function emitNotificationsUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(NOTIFICATIONS_UPDATED_EVENT));
  }
}

export function isSafeWhatsAppUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && url.startsWith('https://wa.me/');
}

export const notificationApi = {
  async list(params: {
    status?: string;
    category?: string;
    priority?: string;
    channel?: string;
    unreadOnly?: boolean;
    failedOnly?: boolean;
    customerId?: number;
    contractId?: number;
    assessmentId?: number;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ items: NotificationItem[]; total: number }> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.category) qs.set('category', params.category);
    if (params.priority) qs.set('priority', params.priority);
    if (params.channel) qs.set('channel', params.channel);
    if (params.unreadOnly) qs.set('unreadOnly', 'true');
    if (params.failedOnly) qs.set('failedOnly', 'true');
    if (params.customerId) qs.set('customerId', String(params.customerId));
    if (params.contractId) qs.set('contractId', String(params.contractId));
    if (params.assessmentId) qs.set('assessmentId', String(params.assessmentId));
    if (params.search) qs.set('search', params.search);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ items: NotificationItem[]; total: number }>(`/api/notifications${suffix}`);
  },

  async unreadCount(): Promise<UnreadCounts> {
    return requestJson<UnreadCounts>('/api/notifications/unread-count');
  },

  async getById(id: number): Promise<NotificationItem> {
    const res = await requestJson<{ notification: NotificationItem }>(`/api/notifications/${id}`);
    return res.notification;
  },

  async markRead(id: number): Promise<void> {
    await requestJson(`/api/notifications/${id}/read`, { method: 'POST' });
    emitNotificationsUpdated();
  },

  async markUnread(id: number): Promise<void> {
    await requestJson(`/api/notifications/${id}/unread`, { method: 'POST' });
    emitNotificationsUpdated();
  },

  async markAllRead(): Promise<{ marked: number }> {
    const res = await requestJson<{ marked: number }>('/api/notifications/mark-all-read', {
      method: 'POST',
    });
    emitNotificationsUpdated();
    return res;
  },

  async retry(id: number): Promise<NotificationItem> {
    const res = await requestJson<{ notification: NotificationItem }>(`/api/notifications/${id}/retry`, {
      method: 'POST',
    });
    emitNotificationsUpdated();
    return res.notification;
  },

  async cancel(id: number, reason?: string): Promise<NotificationItem> {
    const res = await requestJson<{ notification: NotificationItem }>(`/api/notifications/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || 'cancelled_by_user' }),
    });
    emitNotificationsUpdated();
    return res.notification;
  },

  async markDeliveryOpened(deliveryId: number): Promise<NotificationDeliveryItem> {
    const res = await requestJson<{ delivery: NotificationDeliveryItem }>(
      `/api/notifications/deliveries/${deliveryId}/opened`,
      { method: 'POST' }
    );
    emitNotificationsUpdated();
    return res.delivery;
  },

  async confirmDeliverySent(deliveryId: number): Promise<NotificationDeliveryItem> {
    const res = await requestJson<{ delivery: NotificationDeliveryItem }>(
      `/api/notifications/deliveries/${deliveryId}/confirm-sent`,
      { method: 'POST' }
    );
    emitNotificationsUpdated();
    return res.delivery;
  },

  async confirmDeliveryDelivered(deliveryId: number, providerRef?: string): Promise<NotificationDeliveryItem> {
    const res = await requestJson<{ delivery: NotificationDeliveryItem }>(
      `/api/notifications/deliveries/${deliveryId}/confirm-delivered`,
      {
        method: 'POST',
        body: JSON.stringify({ providerRef: providerRef || undefined }),
      }
    );
    emitNotificationsUpdated();
    return res.delivery;
  },

  async listRules(): Promise<NotificationRuleItem[]> {
    const res = await requestJson<{ rules: NotificationRuleItem[] }>('/api/notifications/rules');
    return res.rules;
  },

  async updateRule(
    id: number,
    patch: Partial<{
      name: string;
      description: string | null;
      priority: NotificationPriority;
      channel: NotificationChannel;
      offsetDays: number;
      sendTimeLocal: string;
      isEnabled: boolean;
      recipientStrategy: string;
      targetRoles: string[];
      templateTitle: string;
      templateBody: string;
      confirmProtectedOverride: boolean;
    }>
  ): Promise<NotificationRuleItem> {
    const res = await requestJson<{ rule: NotificationRuleItem }>(`/api/notifications/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.rule;
  },

  async reconcile(processDue = false): Promise<unknown> {
    const res = await requestJson('/api/notifications/reconcile', {
      method: 'POST',
      body: JSON.stringify({ processDue }),
    });
    emitNotificationsUpdated();
    return res;
  },

  async customerHistory(customerId: number, limit = 100): Promise<CustomerCommunicationHistoryItem[]> {
    const res = await requestJson<{ history: CustomerCommunicationHistoryItem[] }>(
      `/api/notifications/customers/${customerId}/history?limit=${limit}`
    );
    return res.history;
  },
};
