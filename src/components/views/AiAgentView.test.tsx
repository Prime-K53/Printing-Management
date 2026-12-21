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
    anomalies: vi.fn(),
    detectAnomalies: vi.fn(),
    setAnomalyStatus: vi.fn(),
    specialists: vi.fn(),
    investigate: vi.fn(),
    workflowCatalog: vi.fn(),
    workflows: vi.fn(),
    automationCatalog: vi.fn(),
    automations: vi.fn(),
    automationRuns: vi.fn(),
    forecastSummary: vi.fn(),
  },
}));

import { AiAgentView } from './AiAgentView';
import { aiApi } from '../../services/v2Api';

const notConfigured = { enabled: false, provider: null, modelName: null, hasApiKey: false };

beforeEach(() => {
  vi.clearAllMocks();
  (aiApi.config as any).mockResolvedValue({ config: notConfigured });
  (aiApi.conversations as any).mockResolvedValue({ conversations: [] });
  (aiApi.anomalies as any).mockResolvedValue({ alerts: [] });
  (aiApi.specialists as any).mockResolvedValue({ specialists: [] });
  (aiApi.workflowCatalog as any).mockResolvedValue({ workflows: [] });
  (aiApi.workflows as any).mockResolvedValue({ runs: [] });
  (aiApi.automationCatalog as any).mockResolvedValue({ catalog: [] });
  (aiApi.automations as any).mockResolvedValue({ automations: [] });
  (aiApi.automationRuns as any).mockResolvedValue({ runs: [] });
  (aiApi.forecastSummary as any).mockResolvedValue({ title: '90-Day Forecast', summary: 'Clear', kpis: [], tables: [], data: { assumptions: [] }, warnings: [] });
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

  it('renders JSONB object evidence safely in Monitor tab without crashing', async () => {
    (aiApi.anomalies as any).mockResolvedValue({
      alerts: [
        {
          id: 1,
          companyId: 1,
          anomalyType: 'overdue_receivables',
          severity: 'warning',
          description: '2 overdue invoices',
          evidence: { count: 2, balance: '5000.00' },
          impactSummary: 'Cash flow exposure of 5000.00',
          recommendedAction: 'Launch follow-up workflow',
          occurrenceCount: 3,
          status: 'open',
          createdAt: '2026-12-20T08:00:00Z',
          resolvedAt: null,
        },
      ],
    });
    render(<AiAgentView />);
    fireEvent.click(screen.getByRole('tab', { name: /Monitor/i }));

    await waitFor(() => {
      expect(screen.getByText('2 overdue invoices')).toBeInTheDocument();
      expect(screen.getByText(/Cash flow exposure of 5000.00/)).toBeInTheDocument();
      expect(screen.getByText(/Launch follow-up workflow/)).toBeInTheDocument();
      expect(screen.getByText(/seen 3×/)).toBeInTheDocument();
      expect(screen.getByText(/"balance": "5000.00"/)).toBeInTheDocument();
    });
  });

  it('opens Analyse, Execute, Forecast, and Automate tabs', async () => {
    render(<AiAgentView />);
    fireEvent.click(screen.getByRole('tab', { name: /Analyse/i }));
    await waitFor(() => expect(screen.getByText(/Cross-module investigation/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /Execute/i }));
    await waitFor(() => expect(screen.getByText(/Multi-step workflow execution/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /Forecast/i }));
    await waitFor(() => expect(screen.getByText(/90-day statistical forecasts/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('tab', { name: /Automate/i }));
    await waitFor(() => expect(screen.getByText(/Schedule recurring intelligence/i)).toBeInTheDocument());
  });
});
