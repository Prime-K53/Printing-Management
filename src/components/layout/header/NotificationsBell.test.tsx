import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  setCurrentView: vi.fn(),
  unreadCount: vi.fn(),
  list: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  retry: vi.fn(),
  dashboardAlerts: vi.fn(),
  permissions: ['notifications:read', 'reports:read'] as string[],
}));

vi.mock('../../../context/AccountingContext', () => ({
  useAccounting: () => ({
    setCurrentView: mocks.setCurrentView,
    companyProfile: { currency: 'K' },
  }),
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: (p: string) => mocks.permissions.includes(p),
  }),
}));

vi.mock('../../../services/notificationApi', () => ({
  notificationApi: {
    unreadCount: mocks.unreadCount,
    list: mocks.list,
    markRead: mocks.markRead,
    markAllRead: mocks.markAllRead,
    retry: mocks.retry,
  },
  NOTIFICATIONS_UPDATED_EVENT: 'pms:notifications-updated',
}));

vi.mock('../../../services/financeControlsApi', () => ({
  financeControlsApi: {
    dashboardAlerts: mocks.dashboardAlerts,
  },
}));

import { NotificationsBell } from './NotificationsBell';

const Harness: React.FC = () => {
  const [open, setOpen] = useState(false);
  return <NotificationsBell open={open} onOpenChange={setOpen} />;
};

function makeNotification(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    title: 'Assessment reminder',
    message: 'Assessment 2 for Riverside is due this week.',
    category: 'assessment',
    priority: 'normal',
    status: 'prepared',
    isRead: false,
    createdAt: new Date().toISOString(),
    contractId: null,
    customerId: null,
    entityType: null,
    entityId: null,
    assessmentDate: null,
    ...over,
  } as any;
}

function makeAlerts(count: number) {
  return {
    generatedAt: new Date().toISOString(),
    counts: {},
    alerts: Array.from({ length: count }, (_, i) => ({
      key: i === 0 ? 'overdue_invoices' : `alert_${i}`,
      severity: i === 0 ? 'critical' : 'warning',
      title: i === 0 ? 'Overdue customer invoices' : `Operational alert ${i + 1}`,
      count: 2,
      amount: i === 0 ? '5400' : undefined,
    })),
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.permissions = ['notifications:read', 'reports:read'];
  mocks.unreadCount.mockResolvedValue({ unread: 2, failed: 1, preparedWhatsApp: 0 });
  mocks.list.mockResolvedValue({ items: [], total: 0 });
  mocks.dashboardAlerts.mockResolvedValue(makeAlerts(3));
  mocks.markRead.mockResolvedValue(undefined);
  mocks.markAllRead.mockResolvedValue({ marked: 2 });
  mocks.retry.mockResolvedValue(makeNotification({ status: 'queued' }));
});

describe('NotificationsBell', () => {
  it('badges unread notifications plus operational alerts', async () => {
    render(<Harness />);
    expect(await screen.findByLabelText(/Notifications, 2 unread, 3 operational alerts/i)).toBeInTheDocument();
  });

  it('switches to the Alerts tab, lists every alert, and navigates on click', async () => {
    const user = userEvent.setup();
    mocks.dashboardAlerts.mockResolvedValue(makeAlerts(6));
    render(<Harness />);
    await user.click(await screen.findByRole('button', { name: /Notifications,/i }));

    // Anchored: the bell's own label ("Notifications, 2 unread, ... alerts")
    // also matches the loose /Notifications/i and /Alerts/i patterns.
    expect(screen.getByRole('button', { name: /^Notifications$/i })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /^Alerts$/i }));
    expect(screen.getByRole('button', { name: /^Alerts$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('Operational alert 6')).toBeInTheDocument();

    await user.click(screen.getByText('Overdue customer invoices'));
    expect(mocks.setCurrentView).toHaveBeenCalledWith('invoices');
  });

  it('searches notifications through the API debounced query', async () => {
    const user = userEvent.setup();
    mocks.list.mockResolvedValue({ items: [makeNotification({ title: 'Bond paper low' })], total: 1 });
    render(<Harness />);
    await user.click(await screen.findByRole('button', { name: /Notifications,/i }));

    await user.type(screen.getByLabelText(/Search notifications/i), 'bond');
    await waitFor(() =>
      expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ search: 'bond' }))
    );
    expect(await screen.findByText('Bond paper low')).toBeInTheDocument();
  });

  it('filters to unread only via the toggle chip', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole('button', { name: /Notifications,/i }));

    await user.click(screen.getByRole('button', { name: 'Unread' }));
    await waitFor(() =>
      expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ unreadOnly: true }))
    );
  });

  it('marks an item read from its icon button without navigating', async () => {
    const user = userEvent.setup();
    mocks.list.mockResolvedValue({
      items: [makeNotification({ id: 42, title: 'Payment received' })],
      total: 1,
    });
    render(<Harness />);
    await user.click(await screen.findByRole('button', { name: /Notifications,/i }));

    await user.click(await screen.findByRole('button', { name: /Mark read: Payment received/i }));
    await waitFor(() => expect(mocks.markRead).toHaveBeenCalledWith(42));
    expect(mocks.setCurrentView).not.toHaveBeenCalled();
  });

  it('retries failed deliveries from the item action', async () => {
    const user = userEvent.setup();
    mocks.list.mockResolvedValue({
      items: [makeNotification({ id: 7, title: 'SMS failed', status: 'failed' })],
      total: 1,
    });
    render(<Harness />);
    await user.click(await screen.findByRole('button', { name: /Notifications,/i }));

    await user.click(await screen.findByRole('button', { name: /Retry notification: SMS failed/i }));
    await waitFor(() => expect(mocks.retry).toHaveBeenCalledWith(7));
    expect(mocks.setCurrentView).not.toHaveBeenCalled();
  });

  it('loads more notifications with offset pagination', async () => {
    const user = userEvent.setup();
    const page1 = Array.from({ length: 10 }, (_, i) =>
      makeNotification({ id: i + 1, title: `Notification ${i + 1}` })
    );
    const page2 = [makeNotification({ id: 11, title: 'Notification 11' })];
    mocks.list
      .mockResolvedValueOnce({ items: page1, total: 11 })
      .mockResolvedValue({ items: page2, total: 11 });
    render(<Harness />);
    await user.click(await screen.findByRole('button', { name: /Notifications,/i }));

    expect(await screen.findByText('Notification 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Load more \(10 of 11\)/i }));
    expect(await screen.findByText('Notification 11')).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ offset: 10 }));
  });

  it('shows a no-match empty state when filters exclude everything', async () => {
    const user = userEvent.setup();
    mocks.list.mockResolvedValue({ items: [], total: 0 });
    render(<Harness />);
    await user.click(await screen.findByRole('button', { name: /Notifications,/i }));

    await user.type(screen.getByLabelText(/Search notifications/i), 'zzz');
    expect(await screen.findByText(/No notifications match the current filters/i)).toBeInTheDocument();
  });
});
