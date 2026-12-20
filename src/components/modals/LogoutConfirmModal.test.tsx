import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LogoutConfirmModal } from './LogoutConfirmModal';

const summary = {
  pendingRecords: 3,
  failedRecords: 1,
  deadLetterRecords: 0,
  pendingAttachments: 2,
  pendingDeliveries: 1,
  conflicts: 1,
  totalPending: 8,
};

describe('LogoutConfirmModal', () => {
  it('shows pending record/attachment counts and requires explicit checkbox before discard', () => {
    const onCancel = vi.fn();
    const onSync = vi.fn().mockResolvedValue(undefined);
    const onDiscard = vi.fn().mockResolvedValue(undefined);

    render(
      <LogoutConfirmModal
        open
        summary={summary}
        syncing={false}
        errorMessage={null}
        onCancel={onCancel}
        onSyncAndLogout={onSync}
        onDiscardAndLogout={onDiscard}
      />
    );

    expect(screen.getByText('5')).toBeInTheDocument(); // 3 + 1 + 0 + 1 records
    expect(screen.getByText('2')).toBeInTheDocument(); // 2 attachments
    expect(screen.getByText(/1 conflict need review/i)).toBeInTheDocument();

    const discardBtn = screen.getByRole('button', { name: /Permanently Discard & Sign Out/i });
    expect(discardBtn).toBeDisabled();

    const checkbox = screen.getByRole('checkbox');
    fireEvent.click(checkbox);
    expect(discardBtn).not.toBeDisabled();

    fireEvent.click(discardBtn);
    expect(onDiscard).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Sync Now & Sign Out/i }));
    expect(onSync).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('prevents closing via Escape or backdrop while syncing', () => {
    const onCancel = vi.fn();
    render(
      <LogoutConfirmModal
        open
        summary={summary}
        syncing
        errorMessage={null}
        onCancel={onCancel}
        onSyncAndLogout={vi.fn()}
        onDiscardAndLogout={vi.fn()}
      />
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('dialog'));
    expect(onCancel).not.toHaveBeenCalled();
  });
});
