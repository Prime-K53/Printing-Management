import React, { useCallback, useEffect, useState } from 'react';
import { Cpu, Database, Lock, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { aiApi, AiBudget, AiConfig } from '../../../services/v2Api';
import { ocrApi, type OcrCapabilitiesResponse } from '../../../services/ocrApi';
import { Button, InlineAlert, SearchableSelect, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
  useReportSettingsDirty,
} from './SettingsSectionShell';

export const AiIntelligencePanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
}) => {
  const { triggerShortcutNotice, setCurrentView } = useAccounting();
  const s = payload.settings;
  const [aiForm, setAiForm] = useState(s.ai);

  // Live /api/ai/config & /api/ai/budget state
  const [aiConfig, setAiConfig] = useState<AiConfig | null>(null);
  const [provider, setProvider] = useState('openrouter');
  const [modelName, setModelName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [fallbackProvider, setFallbackProvider] = useState('');
  const [fallbackModel, setFallbackModel] = useState('');
  const [fallbackApiKey, setFallbackApiKey] = useState('');
  const [models, setModels] = useState<Array<{ id: string; name?: string }>>([]);
  const [discovering, setDiscovering] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);

  const [budget, setBudget] = useState<AiBudget | null>(null);
  const [tokenLimit, setTokenLimit] = useState('250000');
  const [costLimit, setCostLimit] = useState('50');
  const [costPer1k, setCostPer1k] = useState('0.002');
  const [savingBudget, setSavingBudget] = useState(false);

  const [indexing, setIndexing] = useState(false);
  const [purging, setPurging] = useState(false);
  const [ocrCaps, setOcrCaps] = useState<OcrCapabilitiesResponse | null>(null);

  useEffect(() => {
    setAiForm(s.ai);
  }, [s.ai]);

  const loadAiState = useCallback(async () => {
    try {
      const [cfgRes, budRes, capsRes] = await Promise.all([
        aiApi.config(),
        aiApi.budget(),
        ocrApi.capabilities().catch(() => null),
      ]);
      if (capsRes) setOcrCaps(capsRes);
      if (cfgRes.config) {
        setAiConfig(cfgRes.config);
        setProvider(cfgRes.config.provider || 'openrouter');
        setModelName(cfgRes.config.modelName || '');
        setEnabled(Boolean(cfgRes.config.enabled));
        setFallbackProvider(cfgRes.config.fallbackProvider || '');
        setFallbackModel(cfgRes.config.fallbackModel || '');
      }
      if (budRes.budget) {
        setBudget(budRes.budget);
        setTokenLimit(String(budRes.budget.monthlyTokenLimit));
        setCostLimit(String(budRes.budget.monthlyCostLimit));
        setCostPer1k(String(budRes.budget.costPer1kTokens));
      }
    } catch {
      // ignore load issues if role lacks AI config access
    }
  }, []);

  useEffect(() => {
    void loadAiState();
  }, [loadAiState]);

  const dirtyAi = JSON.stringify(aiForm) !== JSON.stringify(s.ai);
  const dirtyProvider =
    destinationId === 'ai_providers_models' &&
    Boolean(
      apiKey.trim() ||
        fallbackApiKey.trim() ||
        (aiConfig &&
          (provider !== (aiConfig.provider || 'openrouter') ||
            modelName !== (aiConfig.modelName || '') ||
            enabled !== Boolean(aiConfig.enabled) ||
            fallbackProvider !== (aiConfig.fallbackProvider || '') ||
            fallbackModel !== (aiConfig.fallbackModel || '')))
    );
  const dirtyBudget =
    destinationId === 'ai_budgets_permissions' &&
    Boolean(
      budget &&
        (Number(tokenLimit) !== Number(budget.monthlyTokenLimit) ||
          Number(costLimit) !== Number(budget.monthlyCostLimit) ||
          Number(costPer1k) !== Number(budget.costPer1kTokens))
    );

  useReportSettingsDirty(canEdit && (dirtyProvider || dirtyBudget));

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modelName.trim()) {
      triggerShortcutNotice('Select or enter a primary model alias', 'error');
      return;
    }
    setSavingProvider(true);
    try {
      await aiApi.saveConfig({
        provider,
        modelName: modelName.trim(),
        apiKey: apiKey.trim() || undefined,
        enabled,
        fallbackProvider: fallbackProvider.trim() || undefined,
        fallbackModel: fallbackModel.trim() || undefined,
        fallbackApiKey: fallbackApiKey.trim() || undefined,
      });
      setApiKey('');
      setFallbackApiKey('');
      triggerShortcutNotice('AI provider, model, and encrypted credential state saved');
      await loadAiState();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save AI provider config', 'error');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDiscoverModels = async () => {
    if (!apiKey.trim() && !aiConfig?.hasApiKey) {
      triggerShortcutNotice('Enter a provider API key above (or save one first) to query available models', 'error');
      return;
    }
    setDiscovering(true);
    try {
      const res = await aiApi.models(provider, apiKey.trim());
      setModels(res.models || []);
      triggerShortcutNotice(`Loaded ${(res.models || []).length} model(s)`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not list models from provider', 'error');
    } finally {
      setDiscovering(false);
    }
  };

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBudget(true);
    try {
      await aiApi.saveBudget({
        monthlyTokenLimit: Number(tokenLimit) || 250000,
        monthlyCostLimit: Number(costLimit) || 50,
        costPer1kTokens: Number(costPer1k) || 0.002,
      });
      triggerShortcutNotice('AI monthly token & spend limits updated');
      await loadAiState();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update AI budget', 'error');
    } finally {
      setSavingBudget(false);
    }
  };

  if (destinationId === 'ai_providers_models') {
    return (
      <div className="space-y-5">
        <InlineAlert tone="info">
          <strong className="font-semibold">Write-Only Encrypted Credential Storage:</strong> Tenant API keys entered below are encrypted with AES-256-GCM server-side and are{' '}
          <strong>never</strong> returned by GET responses.
          {' · '}
          Tenant Key:{' '}
          <StatusBadge tone={aiConfig?.hasApiKey ? 'success' : 'warning'}>
            {aiConfig?.hasApiKey ? 'Configured' : 'Unset'}
          </StatusBadge>
          {' · '}
          Server Env:{' '}
          <StatusBadge tone={payload.environmentStatus.geminiConfigured ? 'success' : 'neutral'}>
            GEMINI_API_KEY {payload.environmentStatus.geminiConfigured ? 'Ready' : 'Unset'}
          </StatusBadge>
        </InlineAlert>

        <SectionCard
          title="AI Provider, Encrypted Keys & Fallback Routing"
          subtitle="Authoritative primary and fallback LLM routing for grounded chat, invoice drafting, and anomaly detection."
          actions={
            <Button variant="secondary" size="sm" onClick={() => setCurrentView('ai-agent')} icon={<Cpu className="h-3.5 w-3.5" />}>
              Open AI Assistant
            </Button>
          }
        >
          <form onSubmit={handleSaveProvider} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldRow label="Primary AI Provider">
                <select
                  className="app-input w-full"
                  value={provider}
                  disabled={!canEdit}
                  onChange={e => setProvider(e.target.value)}
                >
                  <option value="openrouter">OpenRouter</option>
                  <option value="gemini">Google Gemini</option>
                  <option value="openai">OpenAI Compatible</option>
                  <option value="anthropic">Anthropic</option>
                </select>
              </FieldRow>

              <FieldRow
                label={`Primary Model ${models.length > 0 ? `(${models.length} discovered)` : ''}`}
              >
                <div className="flex gap-2">
                  <SearchableSelect
                    className="flex-1"
                    mono
                    allowCustom
                    ariaLabel="Primary Model"
                    placeholder="Select or type a model alias"
                    emptyLabel="No discovered models — click Discover"
                    value={modelName}
                    disabled={!canEdit}
                    onChange={setModelName}
                    options={models.map(m => ({
                      value: m.id,
                      label: m.name || m.id,
                      hint: m.name && m.name !== m.id ? m.id : undefined,
                    }))}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={discovering}
                    onClick={handleDiscoverModels}
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                  >
                    Discover
                  </Button>
                </div>
              </FieldRow>

              <FieldRow
                label="Primary API Key (Write-Only)"
                hint={
                  aiConfig?.hasApiKey
                    ? 'Saved encrypted key is active — leave blank to keep existing key.'
                    : 'Stored encrypted at rest (AES-256-GCM).'
                }
              >
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={aiConfig?.hasApiKey ? '•••••••• (saved) — leave blank to keep' : 'Enter provider API key'}
                  className="app-input w-full font-mono text-xs"
                  value={apiKey}
                  disabled={!canEdit}
                  onChange={e => setApiKey(e.target.value)}
                />
              </FieldRow>

              <div className="flex items-end pb-1">
                <ToggleRow
                  label="Enable AI Assistant"
                  description={`Current server config state: ${aiConfig?.enabled ? 'Active' : 'Disabled'}`}
                  checked={enabled}
                  disabled={!canEdit}
                  onChange={setEnabled}
                />
              </div>

              <FieldRow label="Fallback Provider (Optional)">
                <select
                  className="app-input w-full"
                  value={fallbackProvider}
                  disabled={!canEdit}
                  onChange={e => setFallbackProvider(e.target.value)}
                >
                  <option value="">None (Fail Closed)</option>
                  <option value="openrouter">OpenRouter</option>
                  <option value="gemini">Google Gemini</option>
                  <option value="openai">OpenAI Compatible</option>
                  <option value="anthropic">Anthropic</option>
                </select>
              </FieldRow>

              <FieldRow label="Fallback Model (Optional)">
                <input
                  type="text"
                  placeholder="e.g. gemini-3.5-flash-lite"
                  className="app-input w-full font-mono text-xs"
                  value={fallbackModel}
                  disabled={!canEdit}
                  onChange={e => setFallbackModel(e.target.value)}
                />
              </FieldRow>

              <FieldRow
                label="Fallback API Key (Write-Only, Optional)"
                hint={
                  aiConfig?.hasFallbackApiKey
                    ? 'Fallback encrypted key present — leave blank to keep current.'
                    : 'Required only when enabling a separate fallback credential.'
                }
                className="sm:col-span-2"
              >
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={aiConfig?.hasFallbackApiKey ? '•••••••• (saved) — leave blank to keep' : 'Leave blank if unused'}
                  className="app-input w-full font-mono text-xs"
                  value={fallbackApiKey}
                  disabled={!canEdit}
                  onChange={e => setFallbackApiKey(e.target.value)}
                />
              </FieldRow>
            </div>

            {canEdit && (
              <div className="flex justify-end">
                <Button type="submit" variant="primary" size="sm" loading={savingProvider}>
                  Save Provider Configuration
                </Button>
              </div>
            )}
          </form>
        </SectionCard>
      </div>
    );
  }

  if (destinationId === 'ai_budgets_permissions') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Non-Negotiable AI Safety & Maker-Checker Controls"
          subtitle="Locked governance guardrails ensuring AI remains read-grounded and human-approved."
        >
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ToggleRow
              label="Maker-Checker Enforced"
              description="AI can propose drafts and actions, never post accounting entries directly."
              checked={true}
              disabled={true}
              lockedNotice="Locked"
              onChange={() => {}}
            />
            <ToggleRow
              label="Abstain When Ungrounded"
              description="Assistant must abstain rather than fabricate unverified financial claims."
              checked={true}
              disabled={true}
              lockedNotice="Locked"
              onChange={() => {}}
            />
            <ToggleRow
              label="Memory Is Context-Only"
              description="Vector/semantic memory enriches context only and never supersedes SQL ledger truth."
              checked={true}
              disabled={true}
              lockedNotice="Locked"
              onChange={() => {}}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Monthly Token & Spend Caps"
          subtitle={`Current ceiling: ${budget ? `${budget.monthlyTokenLimit.toLocaleString()} tokens / $${budget.monthlyCostLimit}` : 'Loading...'}`}
        >
          <form onSubmit={handleSaveBudget} className="grid gap-4 sm:grid-cols-4 items-end">
            <FieldRow label="Monthly Token Limit">
              <input
                type="number"
                min={1000}
                step={1000}
                className="app-input w-full font-mono tabular-nums"
                value={tokenLimit}
                disabled={!canEdit}
                onChange={e => setTokenLimit(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Monthly Spend Ceiling">
              <input
                type="number"
                min={0}
                step="1"
                className="app-input w-full font-mono tabular-nums"
                value={costLimit}
                disabled={!canEdit}
                onChange={e => setCostLimit(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Cost / 1K Tokens">
              <input
                type="number"
                min={0}
                step="0.0001"
                className="app-input w-full font-mono tabular-nums"
                value={costPer1k}
                disabled={!canEdit}
                onChange={e => setCostPer1k(e.target.value)}
              />
            </FieldRow>
            <Button type="submit" variant="primary" size="sm" disabled={!canEdit} loading={savingBudget}>
              Update AI Budget
            </Button>
          </form>
        </SectionCard>
      </div>
    );
  }

  if (destinationId === 'ocr_document_intelligence') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="OCR Confidence Thresholds & Manual Review Gating"
          subtitle="Applied server-side in OCR extraction to determine when scans require human verification before posting."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow
              label="OCR Minimum Confidence Threshold (0.10 – 0.99)"
              hint="Fields extracted below this confidence score automatically flag needs_review."
            >
              <input
                type="number"
                step="0.05"
                min={0.1}
                max={0.99}
                className="app-input w-full font-mono tabular-nums"
                value={aiForm.ocrConfidenceThreshold}
                disabled={!canEdit}
                onChange={e =>
                  setAiForm({
                    ...aiForm,
                    ocrConfidenceThreshold: Math.min(0.99, Math.max(0.1, Number(e.target.value) || 0.6)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="OCR Document Scan Retention (Days)">
              <input
                type="number"
                min={7}
                max={3650}
                className="app-input w-full font-mono tabular-nums"
                value={aiForm.ocrRetentionDays}
                disabled={!canEdit}
                onChange={e =>
                  setAiForm({
                    ...aiForm,
                    ocrRetentionDays: Math.min(3650, Math.max(7, Number(e.target.value) || 90)),
                  })
                }
              />
            </FieldRow>
          </div>
          <ToggleRow
            label="Auto-Create Unposted Vendor Bill Drafts Above Confidence Threshold"
            description="Creates a draft bill for operator confirmation; posting still requires explicit approval."
            checked={aiForm.ocrAutoCreateDraft}
            disabled={!canEdit}
            onChange={v => setAiForm({ ...aiForm, ocrAutoCreateDraft: v })}
          />
        </SectionCard>

        <SectionCard
          title="Supported OCR Provider Matrix & Safeguards"
          subtitle="OCR fails closed unless the configured provider and model have a verified image-token bound and enforceable output ceiling."
        >
          {ocrCaps ? (
            <div className="space-y-3 text-xs">
              <InlineAlert tone={ocrCaps.currentConfig.ocrEligible ? 'success' : 'warning'}>
                <span className="font-semibold">
                  Active AI Configuration ({ocrCaps.currentConfig.provider || 'unset'} / {ocrCaps.currentConfig.modelName || 'unset'}):
                </span>{' '}
                {ocrCaps.currentConfig.ocrEligible
                  ? `Eligible for OCR (max output ${ocrCaps.currentConfig.maxOutputTokens?.toLocaleString()} tokens).`
                  : ocrCaps.currentConfig.reason || 'Not OCR-eligible — select a supported provider and model below.'}
              </InlineAlert>

              <div className="grid gap-3 md:grid-cols-3">
                {ocrCaps.capabilities.supported.map(entry => (
                  <div key={entry.provider} className="rounded-lg border border-slate-200 dark:border-white/10 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">{entry.label}</span>
                      <StatusBadge tone="success">Supported</StatusBadge>
                    </div>
                    <p className="text-2xs text-slate-500">{entry.tokenAccountingBasis}</p>
                    <ul className="space-y-0.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                      {entry.models.map(m => (
                        <li key={m.model} className="flex justify-between gap-2">
                          <span>{m.model}</span>
                          <span className="text-slate-400">{m.maxOutputTokens.toLocaleString()}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-white/10 p-3 text-2xs text-slate-600 dark:text-slate-300 space-y-1">
                <div>
                  <strong>Safeguards:</strong> Formats {ocrCaps.capabilities.safeguards.allowedMimeTypes.join(', ')} · Max payload{' '}
                  {Math.round(ocrCaps.capabilities.safeguards.maxPayloadBytes / (1024 * 1024))} MB · Max edge{' '}
                  {ocrCaps.capabilities.safeguards.maxDimension.toLocaleString()} px · Confidence gate{' '}
                  {Math.round((ocrCaps.confidenceThreshold || 0.6) * 100)}%
                </div>
                <div className="text-slate-500">
                  <strong>Fail-Closed Providers:</strong>{' '}
                  {ocrCaps.capabilities.unsupported.map(u => `${u.provider} (${u.reason})`).join(' · ')}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">Loading supported OCR provider matrix…</p>
          )}
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirtyAi}
          saving={savingSection === 'ai'}
          onReset={() => setAiForm(s.ai)}
          onSave={() => void onSaveSection('ai', aiForm)}
        />
      </div>
    );
  }

  // Destination 28: ai_memory_automation
  const reindexNow = async () => {
    setIndexing(true);
    try {
      const r = await aiApi.reindexMemory();
      triggerShortcutNotice(`Memory re-indexed: ${r.upserted} updated, ${r.pruned} pruned`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Memory re-index failed', 'error');
    } finally {
      setIndexing(false);
    }
  };

  const purgeOldConversations = async () => {
    setPurging(true);
    try {
      const r = await aiApi.purge(aiForm.ocrRetentionDays || 90);
      triggerShortcutNotice(`Purged ${r.purged} expired AI records`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Retention purge failed', 'error');
    } finally {
      setPurging(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionCard
        title="Anomaly Detection Thresholds & Context Indexing"
        subtitle="Drives server-side wastage anomaly detection, overdue invoice alerts, and tenant memory maintenance."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={indexing}
              disabled={!canEdit}
              onClick={reindexNow}
              icon={<Database className="h-3.5 w-3.5" />}
            >
              Re-Index Tenant Memory
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={purging}
              disabled={!canEdit}
              onClick={purgeOldConversations}
              icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}
            >
              Purge Expired Logs
            </Button>
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Production Spoilage / Wastage Anomaly Threshold (%)"
            hint="Used by the AI anomaly detector when inspecting press runs for excessive paper or toner waste."
          >
            <input
              type="number"
              min={1}
              max={100}
              className="app-input w-full font-mono tabular-nums"
              value={aiForm.anomalyWastageThresholdPct}
              disabled={!canEdit}
              onChange={e =>
                setAiForm({
                  ...aiForm,
                  anomalyWastageThresholdPct: Math.min(100, Math.max(1, Number(e.target.value) || 10)),
                })
              }
            />
          </FieldRow>
          <FieldRow label="Overdue Receivable Anomaly Threshold (Days)">
            <input
              type="number"
              min={1}
              max={365}
              className="app-input w-full font-mono tabular-nums"
              value={aiForm.anomalyOverdueDaysThreshold}
              disabled={!canEdit}
              onChange={e =>
                setAiForm({
                  ...aiForm,
                  anomalyOverdueDaysThreshold: Math.min(365, Math.max(1, Number(e.target.value) || 7)),
                })
              }
            />
          </FieldRow>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <ToggleRow
            label="Flag Negative Margin Jobs Automatically"
            checked={aiForm.anomalyNegativeMarginAlert}
            disabled={!canEdit}
            onChange={v => setAiForm({ ...aiForm, anomalyNegativeMarginAlert: v })}
          />
          <ToggleRow
            label="Auto-Index Commercial Entities Into Context Memory"
            checked={aiForm.aiMemoryAutoIndex}
            disabled={!canEdit}
            onChange={v => setAiForm({ ...aiForm, aiMemoryAutoIndex: v })}
          />
        </div>
        <div className="flex items-center gap-2 text-2xs text-slate-500">
          <ShieldAlert className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          <Lock className="h-3 w-3 shrink-0" />
          AI semantic memory is read-only context and never modifies balances or overrides SQL financial calculations.
        </div>
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={dirtyAi}
        saving={savingSection === 'ai'}
        onReset={() => setAiForm(s.ai)}
        onSave={() => void onSaveSection('ai', aiForm)}
      />
    </div>
  );
};
