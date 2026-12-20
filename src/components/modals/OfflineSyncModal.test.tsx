import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OfflineSyncModal } from './OfflineSyncModal';
import {
  clearOfflineData,
  putAttachmentOp,
  putConflictRecord,
  putOutboxItem,
} from '../../services/offlineDb';
import type { SyncStatusSnapshot } from '../../services/offlineSyncEngine';

const baseStatus: SyncStatusSnapshot = {
  state: 'pending',
  reachable: true,
  browserOnline: true,
  syncing: false,
  pendingCount: 2,
  failedCount: 0,
  deadLetterCount: 0,
  conflictCount: 1,
  attachmentPendingCount: 1,
  deliveryPendingCount: 0,
  cachedRecordsCount: 10,
  lastSyncedAt: null,
  lastError: null,
  message: '2 pending changes',
};

describe('OfflineSyncModal accessibility and user isolation', () => {
  beforeEach(async () => {
    await clearOfflineData({ includeOutbox: true });
  });

  it('closes on Escape key, backdrop click, and close button, and restores focus', async () => {
    const onClose = vi.fn();
    const trigger = document.createElement('button');
    trigger.textContent = 'Open Sync';
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender } = render(
      <OfflineSyncModal
        open
        onClose={onClose}
        companyId={1}
        companyName="Prime Press"
        userId={101}
        isOfflineSession={false}
        syncStatus={baseStatus}
      />
    );

    const closeBtn = screen.getByRole('button', { name: 'Close offline sync center' });
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(2);

    const dialog = screen.getByRole('dialog');
    // Clicking inner content must NOT close the modal
    fireEvent.click(screen.getByText(/Offline & Sync Center/i));
    expect(onClose).toHaveBeenCalledTimes(2);

    // Clicking backdrop closes the modal
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(3);

    rerender(
      <OfflineSyncModal
        open={false}
        onClose={onClose}
        companyId={1}
        companyName="Prime Press"
        userId={101}
        isOfflineSession={false}
        syncStatus={baseStatus}
      />
    );
    expect(document.activeElement).toBe(trigger);
    document.body.removeChild(trigger);
  });

  it('keeps the file upload input keyboard-accessible and isolates records by userId', async () => {
    await putOutboxItem({
      clientOpId: 'op-own',
      companyId: 1,
      userId: 101,
      entityType: 'customer',
      opType: 'customer.create',
      localId: 'local_1',
      entityId: 'local_1',
      dependsOnClientOpId: null,
      baseVersion: null,
      capturedAt: '2026-12-20T00:00:00.000Z',
      payload: { name: 'Own Customer' },
      syncState: 'pending',
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    });
    await putOutboxItem({
      clientOpId: 'op-other',
      companyId: 1,
      userId: 202,
      entityType: 'vendor',
      opType: 'vendor.create',
      localId: 'local_2',
      entityId: 'local_2',
      dependsOnClientOpId: null,
      baseVersion: null,
      capturedAt: '2026-12-20T00:00:00.000Z',
      payload: { name: 'Other User Vendor' },
      syncState: 'pending',
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    });
    await putAttachmentOp({
      attachmentOpId: 'att-other',
      companyId: 1,
      userId: 202,
      entityType: 'company_vault',
      entityId: 1,
      localEntityId: null,
      fileName: 'secret-other-user.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
      blob: 'x',
      notes: null,
      syncState: 'pending',
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    });
    await putConflictRecord({
      conflictId: 'cnf-other',
      companyId: 1,
      userId: 202,
      entityType: 'customer_contact',
      entityId: '9',
      clientOpId: 'op-c-other',
      localPayload: { phone: '123' },
      serverPayload: { phone: '456' },
      conflictingFields: ['phone'],
      baseVersion: 'v1',
      serverVersion: 'v2',
      reason: 'Other user conflict',
      resolved: false,
      createdAt: '2026-12-20T00:00:00.000Z',
    });

    render(
      <OfflineSyncModal
        open
        onClose={vi.fn()}
        companyId={1}
        companyName="Prime Press"
        userId={101}
        isOfflineSession={false}
        syncStatus={baseStatus}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/customer\.create/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/vendor\.create/)).not.toBeInTheDocument();
    expect(screen.queryByText(/secret-other-user\.pdf/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Other user conflict/)).not.toBeInTheDocument();

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    expect(fileInput.className).toContain('sr-only');
    expect(fileInput.className).not.toContain('hidden');

    expect(
      screen.getByRole('button', { name: 'Discard queued operation customer.create' })
    ).toBeInTheDocument();
  });
});
