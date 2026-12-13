import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NotificationsView } from './NotificationsView';
import { CustomerCommunicationHistoryPanel } from '../notifications/CustomerCommunicationHistoryPanel';
import type {
  CustomerCommunicationHistoryItem,
  NotificationItem,
  NotificationRuleItem,
} from '../../services/notificationApi';

const mockSetCurrentView = vi.fn();
const mockOpenContractRecord = vi.fn();
let mockPermissions = new Set<string>([
  'notifications:read',
  'notifications:write',
  'notifications:manage_rules',
]);

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    setCurrentView: mockSetCurrentView,
    companyProfile: { currency: 'K', theme: 'light' },
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: (perm: string) => mockPermissions.has(perm),
  }),
}));

vi.mock('../../services/recordNavigation', () => ({
  OPEN_VIEW_TAB_EVENT: 'pms:open-view-tab',
  consumePendingViewTabTarget: () => null,
  openContractRecord: (...args: any[]) => mockOpenContractRecord(...args),
  openCustomerRecord: vi.fn(),
  openInvoiceRecord: vi.fn(),
  openBillRecord: vi.fn(),
  openInventoryRecord: vi.fn(),
  openExamRecord: vi.fn(),
}));

const mockList = vi.fn();
const mockUnreadCount = vi.fn();
const mockMarkRead = vi.fn();
const mockMarkUnread = vi.fn();
const mockMarkAllRead = vi.fn();
const mockRetry = vi.fn();
const mockListRules = vi.fn();
const mockCustomerHistory = vi.fn();

vi.mock('../../services/notificationApi', () => ({
  NOTIFICATIONS_UPDATED_EVENT: 'pms:notifications-updated',
  isSafeWhatsAppUrl: (u: string | null | undefined) =>
    typeof u === 'string' && u.startsWith('https://wa.me/'),
  notificationApi: {
    list: (...a: any[]) => mockList(...a),
    unreadCount: (...a: any[]) => mockUnreadCount(...a),
    markRead: (...a: any[]) => mockMarkRead(...a),
    markUnread: (...a: any[]) => mockMarkUnread(...a),
    markAllRead: (...a: any[]) => mockMarkAllRead(...a),
    retry: (...a: any[]) => mockRetry(...a),
    listRules: (...a: any[]) => mockListRules(...a),
    customerHistory: (...a: any[]) => mockCustomerHistory(...a),
    getById: vi.fn(),
    cancel: vi.fn(),
    markDeliveryOpened: vi.fn(),
    confirmDeliverySent: vi.fn(),
    confirmDeliveryDelivered: vi.fn(),
    updateRule: vi.fn(),
    reconcile: vi.fn(),
  },
}));

const sampleNotifications: NotificationItem[] = [
  {
    id: 101,
    companyId: 1,
    ruleId: 1,
    ruleKey: 'assessment_reminder_14d',
    eventType: 'assessment.scheduled_reminder',
    category: 'assessment',
    priority: 'high',
    channel: 'whatsapp',
    title: 'Assessment Reminder: Mid-Term Exam (CNT-2027-01)',
    message:
      'Dear Kamuzu Academy, this is a reminder from Prime Printing services that your Mid-Term Exam is scheduled for 15 May 2027.',
    recipientType: 'customer',
    recipientUserId: null,
    recipientRole: null,
    recipientCustomerId: 12,
    recipientContactId: null,
    recipientName: 'Kamuzu Academy',
    entityType: 'assessment',
    entityId: 55,
    customerId: 12,
    contractId: 7,
    assessmentId: 55,
    assessmentNumber: 1,
    assessmentDate: '2027-05-15',
    scheduleVersion: 1,
    dueDate: '2027-05-01',
    scheduledFor: '2027-05-01T06:00:00Z',
    timezone: 'Africa/Blantyre',
    status: 'failed',
    lateReason: null,
    metadata: { contractNumber: 'CNT-2027-01' },
    isRead: false,
    readAt: null,
    processedAt: '2027-05-01T06:00:02Z',
    cancelledAt: null,
    cancelReason: null,
    createdAt: '2027-04-01T06:00:00Z',
    updatedAt: '2027-05-01T06:00:02Z',
    deliveries: [
      {
        id: 201,
        companyId: 1,
        notificationId: 101,
        channel: 'whatsapp',
        destination: null,
        destinationMasked: null,
        whatsappDeliveryId: null,
        communicationMessageId: null,
        deliveryMode: 'click_to_chat',
        deliveryStatus: 'failed_permanent',
        confirmationStatus: 'failed',
        attemptCount: 1,
        maxAttempts: 5,
        lastAttemptAt: '2027-05-01T06:00:02Z',
        nextRetryAt: null,
        provider: 'recipient_validation',
        providerRef: null,
        whatsappUrl: null,
        failureCode: 'MISSING_PHONE',
        failureReason: 'A recipient phone number is required before opening WhatsApp.',
        isPermanentFailure: true,
        attemptHistory: [],
        preparedAt: null,
        openedAt: null,
        userConfirmedSentAt: null,
        confirmedDeliveredAt: null,
        createdAt: '2027-04-01T06:00:00Z',
        updatedAt: '2027-05-01T06:00:02Z',
      },
    ],
  },
];

const sampleRules: NotificationRuleItem[] = [
  {
    id: 1,
    companyId: 1,
    ruleKey: 'assessment_reminder_14d',
    eventType: 'assessment.scheduled_reminder',
    name: '14-Day Assessment Reminder',
    description: 'Protected default business rule.',
    category: 'assessment',
    priority: 'high',
    channel: 'whatsapp',
    offsetDays: -14,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: true,
    recipientStrategy: 'primary_contact_or_customer',
    targetRoles: ['Administrator'],
    templateTitle: 'Assessment Reminder',
    templateBody: 'Dear {{customer_name}}...',
    config: {},
    updatedAt: '2027-04-01T06:00:00Z',
  },
];

const sampleHistory: CustomerCommunicationHistoryItem[] = [
  {
    notificationId: 101,
    deliveryId: 201,
    purpose: 'Assessment Reminder: Mid-Term Exam (CNT-2027-01)',
    eventType: 'assessment.scheduled_reminder',
    category: 'assessment',
    channel: 'whatsapp',
    contractId: 7,
    contractNumber: 'CNT-2027-01',
    assessmentId: 55,
    assessmentNumber: 1,
    assessmentLabel: 'Mid-Term Exam',
    assessmentDate: '2027-05-15',
    recipientName: 'Kamuzu Academy',
    destinationMasked: '+265***456',
    notificationStatus: 'prepared',
    deliveryMode: 'click_to_chat',
    deliveryStatus: 'opened',
    confirmationStatus: 'awaiting_user_send',
    preparedAt: '2027-05-01T06:00:00Z',
    openedAt: '2027-05-01T06:10:00Z',
    userConfirmedSentAt: null,
    confirmedDeliveredAt: null,
    attemptCount: 2,
    maxAttempts: 5,
    lastAttemptAt: '2027-05-01T06:00:00Z',
    nextRetryAt: null,
    failureCode: null,
    failureReason: null,
    isPermanentFailure: false,
    lateReason: null,
    whatsappUrl: 'https://wa.me/265999123456?text=Hello',
    attemptHistory: [
      {
        attempt: 1,
        at: '2027-05-01T05:55:00Z',
        outcome: 'failed_permanent',
        provider: 'recipient_validation',
        errorCode: 'MISSING_PHONE',
        errorReason: 'Missing phone number',
      },
      {
        attempt: 2,
        at: '2027-05-01T06:00:00Z',
        outcome: 'prepared',
        provider: 'whatsapp_link',
        providerRef: '9',
      },
    ],
    createdAt: '2027-04-01T06:00:00Z',
    scheduledFor: '2027-05-01T06:00:00Z',
  },
];

describe('Notification Centre & Customer Communication History UI (Scenarios #21–#26)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPermissions = new Set([
      'notifications:read',
      'notifications:write',
      'notifications:manage_rules',
    ]);
    mockList.mockResolvedValue({ items: sampleNotifications, total: 1 });
    mockUnreadCount.mockResolvedValue({ unread: 1, failed: 1, preparedWhatsApp: 0 });
    mockMarkRead.mockResolvedValue(undefined);
    mockMarkUnread.mockResolvedValue(undefined);
    mockMarkAllRead.mockResolvedValue({ marked: 1 });
    mockRetry.mockResolvedValue({ ...sampleNotifications[0], status: 'prepared' });
    mockListRules.mockResolvedValue(sampleRules);
    mockCustomerHistory.mockResolvedValue(sampleHistory);
  });

  it('21 & 22. Displays unread count and executes mark-as-read / mark-all-read actions', async () => {
    render(<NotificationsView />);

    await waitFor(() => {
      expect(screen.getByText(/Mark all read \(1\)/i)).toBeInTheDocument();
    });

    const toggleBtn = screen.getByRole('button', { name: /Mark as read/i });
    fireEvent.click(toggleBtn);
    await waitFor(() => expect(mockMarkRead).toHaveBeenCalledWith(101));

    fireEvent.click(screen.getByRole('button', { name: /Mark all read/i }));
    await waitFor(() => expect(mockMarkAllRead).toHaveBeenCalledTimes(1));
  });

  it('23. Navigates to the related contract / assessment when Open is clicked', async () => {
    render(<NotificationsView />);
    await waitFor(() =>
      expect(screen.getByText(/Assessment Reminder: Mid-Term Exam/i)).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole('button', { name: /^Open$/i }));
    expect(mockSetCurrentView).toHaveBeenCalledWith('contracts');
    expect(mockOpenContractRecord).toHaveBeenCalledWith({
      recordId: 7,
      recordNumber: 'CNT-2027-01',
    });
  });

  it('24 & 25. Shows failed notifications, failure reason, and allows authorized retry (blocks unauthorized roles)', async () => {
    const { unmount } = render(<NotificationsView />);
    await waitFor(() =>
      expect(screen.getByText(/Assessment Reminder: Mid-Term Exam/i)).toBeInTheDocument()
    );

    // Click row to inspect detail drawer and failure reason
    fireEvent.click(screen.getByText(/Assessment Reminder: Mid-Term Exam/i));
    await waitFor(() =>
      expect(screen.getByText(/MISSING_PHONE/i)).toBeInTheDocument()
    );

    // Authorized user sees Retry and can trigger it
    const retryBtn = screen.getByRole('button', { name: /Retry Delivery/i });
    fireEvent.click(retryBtn);
    await waitFor(() => expect(mockRetry).toHaveBeenCalledWith(101));

    // Read-only / non-write role does NOT see Retry button
    unmount();
    mockPermissions = new Set(['notifications:read']);
    render(<NotificationsView />);
    await waitFor(() =>
      expect(screen.getByText(/Assessment Reminder: Mid-Term Exam/i)).toBeInTheDocument()
    );
    expect(screen.queryByRole('button', { name: /Retry/i })).not.toBeInTheDocument();
  });

  it('Blocks completely unauthorized users from seeing notifications', () => {
    mockPermissions = new Set();
    render(<NotificationsView />);
    expect(screen.getByText(/Access Restricted/i)).toBeInTheDocument();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('26. Renders Customer Communication History with distinct WhatsApp states and expandable retry log', async () => {
    render(<CustomerCommunicationHistoryPanel customerId={12} customerName="Kamuzu Academy" />);

    await waitFor(() =>
      expect(screen.getByText(/Assessment Reminder: Mid-Term Exam/i)).toBeInTheDocument()
    );

    // Un-conflated status badge: WhatsApp Opened (NOT Confirmed Sent or Provider Delivered)
    expect(screen.getByText(/WhatsApp Opened/i)).toBeInTheDocument();
    expect(screen.getByText(/Attempts: 2\/5/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CNT-2027-01' })).toBeInTheDocument();

    // Expand retry/attempt history log
    fireEvent.click(screen.getByRole('button', { name: /History \(2\)/i }));
    expect(screen.getByText(/Retry & Delivery Attempt History/i)).toBeInTheDocument();
    expect(screen.getByText(/Missing phone number/i)).toBeInTheDocument();
  });
});
