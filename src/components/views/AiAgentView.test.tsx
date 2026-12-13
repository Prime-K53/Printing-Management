import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const notices = vi.hoisted(() => ({ triggerShortcutNotice: vi.fn() }));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    setIsOcrScannerOpen: vi.fn(),
    triggerShortcutNotice: notices.triggerShortcutNotice,
    openSettingsDestination: vi.fn(),
  }),
}));

vi.mock('../../services/v2Api', () => ({
  aiApi: {
    config: vi.fn(),
    conversations: vi.fn(),
    messages: vi.fn(),
    createConversation: vi.fn(),
    deleteConversation: vi.fn(),
    chat: vi.fn(),
    budget: vi.fn(),
    audit: vi.fn(),
  },
}));

import { AiAgentView } from './AiAgentView';
import { aiApi } from '../../services/v2Api';

const notConfigured = { enabled: false, provider: null, modelName: null, hasApiKey: false };

beforeEach(() => {
  vi.clearAllMocks();
  (aiApi.config as any).mockResolvedValue({ config: notConfigured });
  (aiApi.conversations as any).mockResolvedValue({ conversations: [] });
});

describe('AiAgentView chat composer', () => {
  it('accepts a typed question before a provider is configured', async () => {
    render(<AiAgentView />);
    const input = await screen.findByPlaceholderText(/Ask a question/);

    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: 'What is my gross profit?' } });
    expect(input).toHaveValue('What is my gross profit?');
  });

  it('explains why nothing was sent and keeps the question', async () => {
    render(<AiAgentView />);
    const input = await screen.findByPlaceholderText(/Ask a question/);
    fireEvent.change(input, { target: { value: 'How much cash do I have?' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitFor(() =>
      expect(screen.getByText(/AI is not configured yet/i)).toBeInTheDocument()
    );
    expect(aiApi.chat).not.toHaveBeenCalled();
    expect(input).toHaveValue('How much cash do I have?');
  });
});
