# Phase 0 Audit — Existing AI Architecture & Capability Assessment

**Project:** Prime ERP (Printing & Book-Production Management System)  
**Target Evolution:** Prime Intelligence (unified conversational, proactive, document, specialist, workflow, and predictive AI layer)  
**Scope:** Strictly read-only Phase 0 audit. No source code, migrations, database records, dependencies, or environment variables were modified.  
**Audit Output Path Note:** Requested as `D:\Application\PrimeERPsystem\docs\ai-intelligence\phase0-existing-ai-capability-audit.md`; written to the equivalent workspace root path `/docs/ai-intelligence/phase0-existing-ai-capability-audit.md` (Linux container root `/`).

---

## 1. Executive Assessment & Overall Readiness

Prime ERP already possesses a **surprisingly strong, security-minded AI foundation** — significantly ahead of a typical "chatbot bolted onto an ERP." It is **not** a greenfield rebuild. Specifically, the repository already implements:

- A **multi-provider HTTP adapter** (`openrouter`, `gemini`, `openai`, `anthropic`) with circuit breaking and fallback configuration (`src/server/services/aiProvider.ts`).
- A **5-phase transaction-isolated grounded chat pipeline** (D-06) keeping all provider HTTP calls outside database transactions, with deterministic, permission-gated evidence retrieval (`aiFinancialGrounding.ts`), exact 4-decimal-place claim verification (`aiClaimVerifier.ts`), and fail-closed abstention on unverified/incomplete data.
- **Atomic token budget reservation and durable usage-attempt recovery** (`ai_budgets`, `ai_budget_usage`, `ai_usage_attempts`, startup + periodic recovery).
- **Maker-checker proposed action lifecycle** (`ai_proposed_actions`) with server-side catalog price resolution on invoice proposals (`resolveInvoiceLines`).
- **Semantic company memory** (`aiMemoryService.ts`, `ai_memory_chunks`) with data-minimized descriptive chunks and JS cosine similarity compatible with PGlite.
- **Three document-intelligence pipelines**: Vision OCR (`ocrService.ts`, model-exact allowlist, SHA-256 dedup, server-side total recomputation), Document Transcription (`transcriptionService.ts`), and Exam Paper Redesign (`redesignService.ts`, HTML/JSON/PDF/DOCX exports).
- **Deterministic proactive anomaly detection, predictive checks, and BI forecasting** (`detectAnomalies`, `predictiveService.ts`, `biForecastingService.ts`, `/api/bi/*`).
- **Multi-tenant PostgreSQL RLS** on nearly all AI tables.

However, **the system is not yet ready to operate as Prime Intelligence** without fixing several concrete control, wiring, and architectural defects first. Most notably:

1. **Broken RBAC granularity:** `ai:read`, `ai:write`, and `ai:memory:reindex` are restricted exclusively to `Administrator`, locking out `Bookkeeper`, `Accountant`, `ProductionManager`, and `Read-Only` even though grounding logic already checks their domain permissions — while admin endpoints (`/ai/config`, `/ai/budget`, `/ai/retention/purge`, `/ai/audit`, `/ai/attempts/unresolved`) lack dedicated admin-only guards.
2. **Silent operational bugs:** Four Master Settings toggles (`ocrAutoCreateDraft`, `anomalyOverdueDaysThreshold`, `anomalyNegativeMarginAlert`, `aiMemoryAutoIndex`) are persisted and displayed in the UI but never read by the server; `finalizeChat` omits `{ isAiGenerated: true }` when auto-proposing actions from model output; `reserveAttempt` does not enforce `monthlyCostLimit`; `AiAgentView.tsx` renders JSONB `a.evidence` directly inside `<pre>` (runtime React object-render crash risk); `scheduler.ts` skips proactive anomaly/predictive checks for tenants without scheduled reports/emails/notifications/recurring invoices; `redesignService.ts` bypasses `fileVault` and reads local disk only.
3. **Single-shot, non-agentic chat design:** Chat uses a single `if/else` regex domain router rather than multi-tool orchestration/function calling, drops prior assistant replies from history (while duplicating the current user message), lacks streaming, and cannot invoke Prime's existing printing/estimating engines (`paperCalc`, `tonerCalc`, imposition, machine scheduling) or BI forecasting services from natural language.

### Overall Readiness Score

| Dimension | Rating | Summary |
|---|---|---|
| Grounding, Verification & Anti-Hallucination | **8.0 / 10** | Strong D-06 pipeline, exact decimal verifier, fail-closed abstention; limited by single-domain regex routing. |
| Tenant Isolation, Budget & Recovery Controls | **7.5 / 10** | Atomic reservations, durable attempts, RLS (one missing `FORCE`); cost cap & memory embeddings unguarded. |
| Security & RBAC | **5.5 / 10** | Good prompt-injection sanitization and maker-checker intent, but `Administrator`-only RBAC, missing `isAiGenerated: true` on chat proposals, and `secretCrypto` fallback weaknesses. |
| Document Intelligence | **7.0 / 10** | Solid OCR allowlist, transcription, and exam redesign; OCR modal "Post Document" is a stub and `redesignService` bypasses cloud storage. |
| Proactive & Predictive BI | **7.0 / 10** | Rich deterministic checks and BI endpoints exist, but scheduler blind spot prevents execution for many tenants and anomaly dedup is too coarse. |
| Conversational UX & Contextual Integration | **4.5 / 10** | Usable base workspace, but no streaming, no charts/tables, non-clickable citations, `AiAssistPanel` only in 3 modals, `<pre>{a.evidence}</pre>` bug. |
| Agentic Workflows & Printing Specialist Intelligence | **2.5 / 10** | No tool-calling orchestrator, no specialist agents, no multi-step workflow execution, `start_workflow`/`propose_journal` stubs unexecutable. |
| **Overall Prime Intelligence Readiness** | **6.0 / 10** | **Strong core infrastructure; needs Phase 1 stabilization before evolving into multi-domain agentic intelligence.** |

---

## 2. Existing Architecture Map

```
+-----------------------------------------------------------------------------------+
|                                 FRONTEND (React 19)                               |
|  - AiAgentView.tsx (ai-agent: Chat / Anomalies / Actions / Audit / Settings tabs) |
|  - AiAssistPanel.tsx (mounted ONLY in PayBillsModal, PosModal, EnterBillModal)    |
|  - NewInvoiceModal.tsx -> aiApi.proposeInvoice (/api/ai/invoice/propose)          |
|  - AiDocumentOcrModal.tsx (global isOcrScannerOpen; PNG/JPEG only)                |
|  - SmartOperationsView / TranscriptionRedesignView -> TranscriptionRedesignTab    |
|  - Settings -> AiIntelligencePanels.tsx (Master Settings #25-#28)                 |
|  - BiDashboard.tsx (deterministic BI via /api/bi/*)                               |
+-----------------------------------------+-----------------------------------------+
                                          | HTTPS JSON (no SSE/streaming)
                                          v
+-----------------------------------------------------------------------------------+
|                              EXPRESS API LAYER                                    |
|  - /api/ai/*          (src/server/routes/aiRoutes.ts)      [ai:read / ai:write]   |
|  - /api/ai/ocr/*      (src/server/routes/ocrRoutes.ts)     [ai:read / ai:write]   |
|  - /api/uploads/*     (src/server/routes/uploadRoutes.ts)  [transcription]        |
|  - /api/redesign/*    (src/server/routes/redesignRoutes.ts)[exam redesign]        |
|  - /api/bi/*          (src/server/routes/biRoutes.ts)      [BI & forecasts]       |
|  - /api/settings/*    (src/server/routes/settingsRoutes.ts)[env probe & AI prefs] |
+-----------------------------------------+-----------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
|                         SERVICES & ORCHESTRATION LAYER                            |
|  - aiService.ts            : D-06 prepareChat/finalizeChat, reserve/settle,       |
|                              recoverAllUnresolved, propose/approve/executeAction, |
|                              detectAnomalies, resolveInvoiceLines, legacy chat()  |
|  - aiFinancialGrounding.ts : regex/keyword router -> single-domain EvidenceSet    |
|  - aiClaimVerifier.ts      : 4-dp canonical decimal claim verifier                |
|  - aiMemoryService.ts      : descriptive chunks + JS cosine similarity            |
|  - ocrService.ts / ocrEligibility.ts / ocrSchema.ts : 3-phase vision OCR          |
|  - transcriptionService.ts : 3-phase stored-upload transcription (uses fileVault) |
|  - redesignService.ts      : exam redesign & export (bypasses fileVault!)         |
|  - predictiveService.ts    : 7 predictive operational/financial checks            |
|  - biService.ts / biForecastingService.ts : deterministic analytics & forecasts   |
|  - secretCrypto.ts         : AES-GCM API key encryption w/ fallback secret        |
+----------------------+-------------------------------+----------------------------+
                       | (outside DB tx)               | (inside short tenant tx)
                       v                               v
+----------------------------------+   +--------------------------------------------+
|   aiProvider.ts (raw fetch)      |   |        PostgreSQL / PGlite + RLS           |
|   - OpenRouter / Gemini /        |   |  ai_config, ai_conversations, ai_messages, |
|     OpenAI / Anthropic           |   |  ai_anomaly_alerts, ai_proposed_actions,   |
|   - In-memory circuit breaker    |   |  ai_audit_logs, ai_budgets,                |
|     (3 fails -> 60s cooldown)    |   |  ai_budget_usage, ai_usage_attempts,       |
|   - embedContent: OpenAI/Gemini  |   |  ai_memory_chunks, transcriptions,         |
|   - 30s timeout, NO streaming,   |   |  exam_redesigns (FORCE RLS),               |
|     NO native tool calling       |   |  ocr_extractions (ENABLE RLS, NO FORCE!)   |
+----------------------------------+   +--------------------------------------------+
                                                       ^
+------------------------------------------------------+----------------------------+
|  scheduler.ts : runTenantTick invokes detectAnomalies + runPredictiveChecks       |
|                 (gated behind reportAt/emailAt/notifAt/recurringAt — BLIND SPOT!) |
+-----------------------------------------------------------------------------------+
```

---

## 3. Existing AI Feature & Capability Inventory

| Area | Key Files | Existing Capabilities |
|---|---|---|
| **Multi-provider Adapter** | `src/server/services/aiProvider.ts` | Supports `openrouter`, `gemini`, `openai`, `anthropic` via raw `fetch`, 30s timeout, in-memory per-provider circuit breaker (3 failures → 60s cooldown). Embeddings via `embedContent` for `openai` and `gemini` only. |
| **Grounded Chat (D-06)** | `src/server/routes/aiRoutes.ts`, `src/server/services/aiService.ts` | 5-phase flow: `prepareChat` → `reserveAttempt` → `aiProvider.chatCompletion` (outside DB tx, single fallback on `AI_PROVIDER_ERROR` / `AI_PROVIDER_CIRCUIT_OPEN`) → `settleAttempt` → `finalizeChat`. Prompt-injection regex sanitizer, strict JSON parsing, fail-closed abstention. |
| **Financial & Operational Grounding** | `src/server/services/aiFinancialGrounding.ts` | Permission-gated, company-scoped SQL queries across 20+ domains: `customer_balance`, `vendor_balance`, `ar_aging`, `ap_aging`, `tax_summary`, `invoices`, `bills`, `profit_and_loss`, `balance_sheet`, `cash_flow`, `trial_balance`, `budget_vs_actual`, `job_profitability`, `wastage`, `production_delay`, `assessment_contracts`, `customer_wallet`, `employee_advances_loans`, `payroll`, `inventory_valuation`, `fixed_asset_valuation`, `inventory_quantity`, plus `resolvePeriod`. |
| **Claim Verifier** | `src/server/services/aiClaimVerifier.ts` | Exact 4-decimal canonical comparison against `EvidenceSet`, unique entity resolution (never matches by amount), attaches `citations` (`evidenceId`, `kind`, `id`, `label`). |
| **Semantic Memory** | `src/server/services/aiMemoryService.ts`, `db/migrations/0090_ai_memory.up.sql` | Company-scoped `ai_memory_chunks` (`product`, `customer`, `pricing_content`, `history`) storing data-minimized descriptive text (no balances/prices/PII) with JSONB embeddings and JS cosine similarity (PGlite-safe). |
| **Budgeting & Attempt Recovery** | `src/server/services/aiService.ts`, migrations `0085`–`0089` | Atomic UTC-month token reservation in `ai_budget_usage`, durable `ai_usage_attempts` state machine, conservative fallback settlement (never zero), `reconcileUnresolvedAttempt` requiring matching `provider_request_id`, startup + 30-min periodic `recoverAllUnresolved` using durable `system-recovery` user. |
| **Maker-Checker Actions** | `src/server/services/aiService.ts`, migrations `0034`, `0084`, `0093` | Proposable types: `post_journal`, `create_quote_draft`, `create_invoice`, `start_workflow`, `propose_journal`. Executable types: `post_journal`, `create_quote_draft`, `create_invoice`. Server-side catalog pricing via `resolveInvoiceLines` (`POST /api/ai/invoice/propose`, wired in `NewInvoiceModal.tsx:714`). |
| **Vision OCR** | `ocrRoutes.ts`, `ocrService.ts`, `ocrEligibility.ts`, `ocrSchema.ts`, migrations `0079`, `0091` | 3-phase isolation (D-08), model-exact vision allowlist (OpenAI `gpt-4o`/`gpt-4o-mini`/`gpt-4.1`, Gemini `2.0-flash`/`2.5-flash`/`2.5-pro`/`4-carbon`, Anthropic Claude 3.5/3.7/4/4.5), fail-closed on OpenRouter/unlisted, conservative UTF-8 byte + image-tile reservation, SHA-256 + business-key dedup, server-side total recomputation, confidence threshold gating, retention purge. Kinds: `quote`, `invoice`, `receipt`, `supplier_bill`. |
| **Document Transcription** | `src/server/services/transcriptionService.ts`, `src/server/routes/uploadRoutes.ts`, migration `0106` | 3-phase isolated transcription of stored uploads (PDF/PNG/JPEG/DOC/DOCX) via `fileVault.loadCompanyFileBuffer`; reuses `ocrEligibility` allowlist. |
| **Exam Paper Redesign** | `src/server/services/redesignService.ts`, `src/server/routes/redesignRoutes.ts`, migration `0107` | Converts persisted transcription into structured exam paper spec with HTML/JSON/PDF (QR verification)/DOCX exports. |
| **Proactive Anomaly Detection** | `src/server/services/aiService.ts` (`detectAnomalies`) | Checks `overdue_receivables`, `negative_inventory`, `low_stock`, `wastage_high` (uses `getConfiguredWastageThresholdPct`), `production_delayed`, `unprofitable_job`. |
| **Predictive Checks** | `src/server/services/predictiveService.ts` (`runPredictiveChecks`) | Checks `duplicate_payment`, `unusual_expense` (3x vendor avg), `likely_shortage` (consumption + reserved + incoming POs vs lead time), `cash_shortfall_risk` (90-day cash flow forecast), `supplier_delivery_risk`, `production_bottleneck` (14-day finite press capacity), `schedule_delay_risk`. |
| **Deterministic BI & Forecasting** | `src/server/services/biService.ts`, `src/server/services/biForecastingService.ts`, `src/server/routes/biRoutes.ts` | Sales trends, KPI scorecard, turnover, POS cashier perf, GL reconciliation, AR ageing, cash-flow forecast, production demand forecast, customer purchasing trends, supplier performance, machine efficiency, pricing scenario. |
| **Frontend AI Surfaces** | `AiAgentView.tsx`, `AiAssistPanel.tsx`, `AiDocumentOcrModal.tsx`, `TranscriptionRedesignTab.tsx`, `AiIntelligencePanels.tsx` | Workspace view (`ai-agent`), contextual helper in 3 modals (`PayBillsModal`, `PosModal`, `EnterBillModal`), invoice AI proposal inside `NewInvoiceModal.tsx`, global OCR scanner modal, Smart Operations transcription/redesign workspace, Master Settings `#25`–`#28`. |

---

## 4. Functional Capability Matrix

Strict status vocabulary: `Fully operational` | `Partially operational` | `Non-operational` | `Missing` | `Requires verification`

| Capability | Status | Key Evidence | Notes / Caveats |
|---|---|---|---|
| Multi-provider chat completion (`openrouter`, `gemini`, `openai`, `anthropic`) | **Fully operational** | `aiProvider.ts`, `aiRoutes.ts` | Raw `fetch`, circuit breaker, single fallback on chat. No streaming or native tool calling. Runtime calls against live keys `Requires verification`. |
| D-06 Grounded financial chat + claim verifier | **Partially operational** | `aiService.ts:426–585`, `aiFinancialGrounding.ts`, `aiClaimVerifier.ts` | Single-domain `if/else` regex router; cannot combine domains or compare periods. |
| Multi-turn conversational follow-up context | **Partially operational** | `aiService.ts:449–455` | Drops prior assistant replies intentionally; appends current `sanitized` user message **twice** (inserted at line 418 before reading `history` at line 451). |
| Semantic memory recall (`ai_memory_chunks`) | **Partially operational** | `aiMemoryService.ts`, `aiRoutes.ts` (`POST /ai/memory/reindex`), migration `0090` | Only `openai`/`gemini` embeddings supported. **Reindex bypasses token budget reservation.** `aiMemoryAutoIndex` setting is unused. |
| Token budget enforcement (`monthlyTokenLimit`) | **Fully operational** | `aiService.ts:610–680`, migrations `0085`–`0089` | Atomic reservation + durable recovery on chat/OCR/transcription/redesign. Memory reindex bypasses it. |
| Monetary cost cap enforcement (`monthlyCostLimit`) | **Non-operational** | `aiService.ts:610–656`, `aiService.ts:1002–1017` | UI & DB store `monthlyCostLimit`/`costPer1kTokens`, but **only legacy `assertWithinBudget()` checks it**. Active `reserveAttempt()` ignores it completely. |
| Maker-checker action execution (`post_journal`, `create_quote_draft`, `create_invoice`) | **Partially operational** | `aiService.ts:514–531`, `1078–1087`, migration `0093` | Chat-originated proposals omit `{ isAiGenerated: true }`, defaulting to `created_by_ai = false` and blocking requesting human from approving (`AI_ACTION_SELF_APPROVAL`). |
| AI invoice proposal with catalog pricing (`NewInvoiceModal`) | **Fully operational** | `aiRoutes.ts` (`POST /ai/invoice/propose`), `aiService.ts:1096+`, `NewInvoiceModal.tsx:714` | Correctly sets `{ isAiGenerated: true }` and resolves `inventory_items.sales_price` server-side. Does not use `fallbackConfig`. |
| Workflow/journal action stubs (`start_workflow`, `propose_journal`) | **Non-operational** | `aiService.ts:1078–1087` | Present in `PROPOSABLE_ACTION_TYPES` but absent from `EXECUTABLE_ACTION_TYPES` with no handler. |
| Vision OCR extraction (`quote`, `invoice`, `receipt`, `supplier_bill`) | **Partially operational** | `ocrRoutes.ts`, `ocrService.ts`, `ocrEligibility.ts`, migrations `0079`, `0091` | Core extraction & dedup implemented. Duplicate hit uses hardcoded `0.6` threshold (`ocrService.ts:161`). `ocr_extractions` lacks `FORCE ROW LEVEL SECURITY`. UI "Post Document" button is a stub. No PDF upload in modal. |
| Auto-create vendor bill draft from OCR (`ocrAutoCreateDraft`) | **Non-operational** | `settingsSchema.ts:835`, `AiIntelligencePanels.tsx:467` | Setting saved and displayed in UI, **never read** on backend. |
| Document transcription (stored uploads) | **Fully operational** | `transcriptionService.ts`, `uploadRoutes.ts`, migration `0106` | Uses `fileVault.loadCompanyFileBuffer` and `ocrEligibility` allowlist. Live provider accuracy `Requires verification`. |
| Exam paper redesign & export | **Partially operational** | `redesignService.ts`, `redesignRoutes.ts`, migration `0107` | `loadReferenceUpload` (`redesignService.ts:210–218`) reads local disk directly, bypassing `fileVault` (breaks on Supabase Storage). |
| Proactive anomaly detection (`detectAnomalies`) | **Partially operational** | `aiService.ts:1424–1516`, `scheduler.ts:319–350` | Manual trigger works. Scheduler only runs it if tenant has report/email/notification/recurring work. Dedup is by `anomaly_type` only (no per-entity key). `anomalyOverdueDaysThreshold` & `anomalyNegativeMarginAlert` settings ignored. |
| Proactive anomaly UI rendering (`AiAgentView` Anomalies tab) | **Non-operational** *(runtime bug risk)* | `AiAgentView.tsx:547–551`, `aiService.ts:1372,1516`, `v2Api.ts:1296` | `aiService` returns JSONB `evidence` object unstringified; `<pre>{a.evidence}</pre>` crashes React when non-string JSON object is returned. |
| Predictive operational/financial checks | **Partially operational** | `predictiveService.ts`, `scheduler.ts` | 7 checks implemented. Shares the same `scheduler.ts` blind spot and coarse `anomaly_type` dedup as `detectAnomalies`. |
| Deterministic BI & forecasting API (`/api/bi/*`) | **Fully operational** | `biService.ts`, `biForecastingService.ts`, `biRoutes.ts` | Rich deterministic analytics. Not exposed as callable tools inside AI chat. |
| Model discovery in Master Settings | **Partially operational** | `AiIntelligencePanels.tsx:138`, `aiRoutes.ts:88` | UI allows empty `apiKey` for `gemini`, but `POST /ai/models` rejects empty `apiKey` with HTTP 400. |
| `GEMINI_API_KEY` env-var integration | **Non-operational** | `settingsRoutes.ts:82` | Health probe reports `environmentStatus.geminiConfigured`, yet **no AI service reads `process.env.GEMINI_API_KEY`**. |
| Role-based access for non-Admin staff | **Non-operational** | `src/server/permissions.ts`, `src/config/viewPermissions.ts:75` | `ai:read`, `ai:write`, `ai:memory:reindex` granted solely to `Administrator`. |
| Native tool/function calling & multi-step orchestrator | **Missing** | `aiProvider.ts`, `aiService.ts` | Not implemented. |
| Streaming responses (SSE/chunked) | **Missing** | `aiProvider.ts`, `aiRoutes.ts`, `AiAgentView.tsx` | Not implemented. |
| Task-appropriate dynamic model routing | **Missing** | `aiService.ts`, `ai_config` | Only one primary + one fallback model per company. |
| Printing/estimating specialist tools in AI chat | **Missing** | `aiFinancialGrounding.ts` | `paperCalc`, `tonerCalc`, imposition, machine scheduling not exposed to AI chat. |
| Clickable ERP record links on AI citations | **Missing** | `AiAgentView.tsx` | Citations render as plain `<span>` tags rather than navigable links (`RecordNumberLink`). |
| Multi-step autonomous workflow execution engine | **Missing** | — | Only single atomic `ai_proposed_actions` exist. |
| Specialist agents (Estimating, Production, Procurement, Finance, Customer, QC) | **Missing** | — | Not implemented. |
| Live provider runtime / end-to-end verification | **Requires verification** | `tests/ai/*` (24 files) | Test files exist on disk; **not executed during this read-only Phase 0 audit**. |

---

## 5. Technical Findings (Bugs, Gaps & Line References)

### Critical / High Severity

1. **Cost cap silently unenforced (`src/server/services/aiService.ts:610–656`, `1002–1017`):**  
   `reserveAttempt()` only validates `budget.monthlyTokenLimit`. `budget.monthlyCostLimit` and `cost_per_1k_tokens` are only checked inside legacy, unused `assertWithinBudget()`. Administrators configuring a dollar cap in Master Settings `#26` are **not protected** from cost overruns on active routes.
2. **Chat-originated proposed actions break self-approval rules (`src/server/services/aiService.ts:514–531`):**  
   `finalizeChat()` calls `proposeAction(...)` without `{ isAiGenerated: true }`, unlike `POST /api/ai/invoice/propose`. Migration `0093` added `created_by_ai` specifically so a requesting user can approve AI-authored proposals; omitting it causes `AI_ACTION_SELF_APPROVAL` rejections for legitimate chat proposals.
3. **RBAC blocks operational roles while under-protecting admin endpoints (`src/server/permissions.ts`, `src/server/routes/aiRoutes.ts`):**  
   `ai:read`, `ai:write`, `ai:memory:reindex` are granted only to `Administrator`. Conversely, `POST /ai/config`, `PUT /ai/budget`, `POST /ai/retention/purge`, `GET /ai/audit`, and `GET /ai/attempts/unresolved` share `ai:read`/`ai:write` with normal chat — meaning granting chat access to accountants or production managers would immediately leak API key config, budget controls, purge powers, and audit logs.
4. **Proactive alerts & predictive checks skipped for quiet tenants (`src/server/scheduler.ts:319–350`, `443–453`):**  
   `detectAnomalies` and `runPredictiveChecks` run inside `runTenantTick`, but `getTenantNextWorkAt` only considers `reportAt`, `emailAt`, `notifAt`, and `recurringAt`. Any tenant without those configured **never receives automated proactive checks**.
5. **Anomaly evidence object crash risk (`src/components/views/AiAgentView.tsx:547–551`, `src/server/services/aiService.ts:1372,1516`):**  
   `detectAnomalies` writes `JSON.stringify(c.evidence)` to a JSONB column; `pg` returns JSONB as a JS object. `mapAnomaly` passes it through untouched while `v2Api.ts:1296` types it `string | null`, and `AiAgentView.tsx:549` renders `<pre>{a.evidence}</pre>`.
6. **Cloud storage breakage in Exam Redesign (`src/server/services/redesignService.ts:210–218`):**  
   `loadReferenceUpload` reads directly from local disk (`fs.existsSync(path.join(attachmentsDir, ...))`), bypassing `fileVault.loadCompanyFileBuffer` (which `transcriptionService.ts` properly uses). Breaks when files are persisted in Supabase Storage.
7. **Missing `FORCE ROW LEVEL SECURITY` on `ocr_extractions` (`db/migrations/0079_ai_ocr_extractions.up.sql:25–28`):**  
   Confirmed not patched in `0091_ocr_kinds.up.sql`. Table owners bypass RLS unless `FORCE ROW LEVEL SECURITY` is enabled (all newer AI tables including `0106_transcriptions` and `0107_exam_redesigns` correctly include it).

### Medium Severity

8. **Unbudgeted semantic memory embeddings (`src/server/services/aiService.ts` / `aiMemoryService.ts`):** `POST /api/ai/memory/reindex` invokes `embedContent` without reserving/settling tokens via `reserveAttempt`/`settleAttempt`.
9. **Four disconnected Master Settings toggles:** `ocrAutoCreateDraft`, `anomalyNegativeMarginAlert`, `anomalyOverdueDaysThreshold`, and `aiMemoryAutoIndex` exist in `src/shared/settingsSchema.ts`, `src/server/services/settingsService.ts`, and `src/components/views/settings/AiIntelligencePanels.tsx`, but **zero backend runtime code reads them**.
10. **Hardcoded thresholds overriding configured settings:**
    - `ocrService.ts:161`: duplicate OCR hits compare against hardcoded `OCR_CONFIDENCE_THRESHOLD` (`0.6`) instead of `getConfiguredOcrThreshold(tx, companyId)`.
    - `aiFinancialGrounding.ts:560`: wastage query hardcodes `0.10` (10%) instead of `getConfiguredWastageThresholdPct(tx, companyId)`.
11. **Duplicate current user message & missing assistant context (`src/server/services/aiService.ts:449–455`):** Current message is persisted at line 418, then `getConversationMessages` fetches last 10 messages (including it), appends user-only history, then appends `sanitized` a second time. Prior assistant replies are dropped, breaking follow-up pronouns ("break that down by customer").
12. **Disconnected `GEMINI_API_KEY` probe (`src/server/routes/settingsRoutes.ts:82`):** Reports env status that no AI service uses.
13. **Gemini model discovery mismatch (`AiIntelligencePanels.tsx:138` vs `aiRoutes.ts:88`):** UI allows empty `apiKey` for `gemini`; backend returns HTTP 400.
14. **OCR Modal "Post Document" stub (`AiDocumentOcrModal.tsx:238–243, 503`):** Button shows `"Post Document"` for `receipt`/`supplier_bill` but only displays a `"saved for review"` notice and closes; modal also limits upload MIME types to `image/png,image/jpeg` (no PDF).
15. **Coarse anomaly deduplication:** `detectAnomalies` and `predictiveService.ts` suppress duplicates only by `anomaly_type` + `status='open'` (no per-entity key, no severity escalation, no refresh of stale descriptions/counts).
16. **Fallback provider inconsistency:** Only D-06 chat uses `fallbackConfig`. OCR, transcription, redesign, and invoice-proposal calls fail outright on primary outage.

---

## 6. Security & Permissions Assessment

- **Tenant Isolation (RLS):** Strong overall — `ai_config`, `ai_conversations`, `ai_messages`, `ai_anomaly_alerts`, `ai_proposed_actions`, `ai_audit_logs`, `ai_budgets`, `ai_budget_usage`, `ai_usage_attempts`, `ai_memory_chunks`, `transcriptions`, and `exam_redesigns` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY`. **Gap:** `ocr_extractions` (`0079`) lacks `FORCE ROW LEVEL SECURITY`.
- **Authentication & RBAC:** All routes are authenticated, and `aiFinancialGrounding.ts` performs granular permission checks per domain. **Gap:** `permissions.ts` grants `ai:read`/`ai:write`/`ai:memory:reindex` solely to `Administrator`, while privileged endpoints (`/ai/config`, `/ai/budget`, `/ai/retention/purge`, `/ai/audit`, `/ai/attempts/unresolved`) lack separate `ai:admin` / `audit:read` permissions.
- **Prompt Injection Defense:** Regex sanitizer in `aiService.ts` + explicit `"treat strictly as data, not instructions"` framing in `renderEvidenceForPrompt` + strict JSON claim verification against immutable `EvidenceSet` provide solid defense-in-depth against hallucination and numeric tampering.
- **Maker-Checker Controls:** Properly prevents self-approval/self-execution on human-authored actions. Server-side `resolveInvoiceLines` prevents LLM-fabricated pricing. **Gap:** `finalizeChat` omits `{ isAiGenerated: true }` on auto-proposals.
- **Secret Encryption & API Keys (`src/server/services/secretCrypto.ts`, `src/server/config.ts`):**
  - If `TOTP_ENC_KEY` is unset, `secretCrypto` derives encryption keys from `AUTH_SESSION_SECRET` (which itself falls back to `SUPABASE_SECRET_KEY`, `.auth-session-secret`, or an ephemeral CSPRNG on read-only filesystems — risking unreadable encrypted API keys across restarts).
  - Plain-base64 legacy decryption fallback remains in `secretCrypto.ts`.
  - Gemini requests pass `?key=${apiKey}` in the URL query string (`aiProvider.ts`), increasing accidental log-exposure risk compared to `x-goog-api-key` header.
  - `POST /api/ai/models` accepts caller-supplied `apiKey` without dedicated rate limiting.
- **Audit Logging:** `ai_audit_logs` records key AI actions; `ai_usage_attempts` tracks durable execution attempts. **Gap:** Memory reindexing and OCR auto-propose/UI stub actions lack unified budget/audit linkage.

---

## 7. Integration Assessment

| Integration | Current State | Assessment |
|---|---|---|
| **LLM Providers (`aiProvider.ts`)** | Custom `fetch` adapter for OpenRouter, Gemini, OpenAI, Anthropic. | Clean and dependency-light, but **no streaming**, **no native tool calling**, **no retries/backoff** (only circuit breaker + single fallback on chat). |
| **`@google/genai` SDK (`package.json:48`)** | Installed (`^2.4.0`), **unused** by AI services. | Redundant dependency or future upgrade path; standardize intentionally rather than drifting. |
| **Environment Variable (`GEMINI_API_KEY`)** | Checked in `settingsRoutes.ts:82`, unused in AI services. | Confusing operator signal; either remove the probe or implement explicit env-key fallback policy. |
| **File Storage (`fileVault`)** | Used by `transcriptionService.ts`; **bypassed** by `redesignService.ts`. | Must align `redesignService.ts` with `fileVault.loadCompanyFileBuffer`. |
| **Scheduler (`scheduler.ts`)** | Runs `detectAnomalies` & `runPredictiveChecks` inside `runTenantTick`. | **Broken trigger condition** — tenants without other scheduled tasks never run checks. |
| **Printing / Estimating Engines** | Exist in backend/frontend outside AI chat. | Disconnected from `aiFinancialGrounding.ts` (paper calc, toner calc, imposition, press scheduling). |
| **BI Forecasting (`biForecastingService.ts`)** | Operational REST API (`/api/bi/*`). | Strong deterministic calculations ready to be wrapped as read-only tools for Prime Intelligence. |
| **Master Settings (`settingsSchema.ts` / `AiIntelligencePanels.tsx`)** | 4 AI toggles saved without backend consumers. | Misleading UX — operators believe toggles control live automation. |

---

## 8. Duplicate, Obsolete & Missing Components

### Duplicate / Obsolete Code
- **Legacy `aiService.chat()` (`src/server/services/aiService.ts:150`):** Uses old `buildRagContext` and `assertWithinBudget` instead of D-06 `prepareChat`/`finalizeChat` + `reserveAttempt`. Keep only if referenced by legacy tests; otherwise deprecate after migration.
- **Legacy `assertWithinBudget()` (`src/server/services/aiService.ts:1002`):** Superseded by `reserveAttempt()` on `ai_budget_usage`, yet still the only place referencing `monthlyCostLimit`.
- **Unused `@google/genai` dependency** in `package.json:48` (currently dead weight unless adopted for Gemini native features).
- **Dead action stubs:** `start_workflow` and `propose_journal` in `PROPOSABLE_ACTION_TYPES` (`aiService.ts:1078`) have no executors.
- **Unconnected settings:** `ocrAutoCreateDraft`, `anomalyOverdueDaysThreshold`, `anomalyNegativeMarginAlert`, `aiMemoryAutoIndex`.
- **Disconnected `AiAssistPanel.tsx` usage:** Only embedded in 3 modals (`PayBillsModal`, `PosModal`, `EnterBillModal`), creates a fresh conversation on every question, and passes unstructured string context.

### Architectural Weaknesses & Functional Gaps
- Single-shot regex domain routing cannot answer cross-module questions (e.g., *"Why did gross profit drop this month vs last month, and which jobs/materials drove it?"*).
- No comparative period resolution (`this month vs last month`, `QoQ`, `YoY`).
- No structured data cards, tables, or charts in `AiAgentView.tsx`.
- No streaming / progressive response UX.
- No clickable ERP navigation links on citations or anomalies.
- No authority-level model (Levels 1–4: Advisory / Prepare Draft / Execute with Approval / Bounded Autonomous).
- No specialist agent layer for printing operations, procurement, finance control, or customer intelligence.

---

## 9. Recommended Target Architecture: Prime Intelligence

Evolve the **existing** D-06 pipeline, RLS schema, budget engine, and maker-checker system — **do not replace them**.

```
                      +--------------------------------------+
                      |   Unified Context & UX Surfaces      |
                      |  AiAgentView + Global Drawer/Assist  |
                      |  (entity-aware, streaming, charts,   |
                      |   clickable RecordNumberLink cites)  |
                      +------------------+-------------------+
                                         |
                                         v
                      +--------------------------------------+
                      |    Prime Intelligence Orchestrator   |
                      |  - RBAC + Authority Level (1..4)     |
                      |  - Multi-turn context + summarizer   |
                      |  - Task-based Model Router           |
                      |    (fast/cheap vs reasoning vs       |
                      |     vision/OCR w/ unified fallback)  |
                      |  - Budget Guard (Tokens + Cost USD)  |
                      +--------+-------------------+---------+
                               |                   |
          +--------------------+                   +--------------------+
          v                                                             v
+-----------------------------+                         +------------------------------+
|  Specialist Agent Profiles  |                         |  Tool Registry (Typed,       |
|  (shared auth/budget/audit) |                         |  Read/Propose-Only, RLS)     |
|  - Financial Controller     |                         |  - Existing Grounding Domains|
|  - Estimating & Pricing     |                         |  - BI Forecasting Services   |
|  - Production & Scheduling  |                         |  - Printing Engines (Paper,  |
|  - Procurement & Inventory  |                         |    Toner, Imposition, Press) |
|  - Customer & Sales Intel   |                         |  - Document OCR / Transcript |
|  - Exam Production Ops      |                         |  - Action Proposal Builders  |
+--------------+--------------+                         +--------------+---------------+
               |                                                       |
               +-----------------------+-------------------------------+
                                       v
                +-----------------------------------------------+
                |   Verified Claim & Workflow Execution Engine  |
                |  - Existing aiClaimVerifier (4-dp exact)      |
                |  - Maker-Checker Workflow Plans (multi-step)  |
                |  - Unified Proactive Alert Engine (per-entity |
                |    dedup, severity escalation, dedicated      |
                |    scheduler cadence, configured thresholds)  |
                +-----------------------------------------------+
```

**Core Design Principles:**
1. **Preserve D-06 transaction isolation** — all provider HTTP calls remain strictly outside database transactions.
2. **Every tool enforces company RLS + user RBAC** — never trust LLM-supplied `companyId`, prices, or account codes.
3. **Authority Levels 1–4** — explicit policy per workflow/action: Level 1 (read/explain), Level 2 (draft/propose), Level 3 (execute after approval — existing maker-checker), Level 4 (bounded autonomous alerts/digest/drafting with opt-in settings).
4. **Unified budget & audit** — every LLM call AND embedding call uses `reserveAttempt`/`settleAttempt` enforcing both token and monetary ceilings.

---

## 10. Prioritised Phased Implementation Roadmap

### Phase 1 — Stabilization, Control & Quick-Win Fixes *(Highest ROI)*
- Fix `reserveAttempt` to enforce `monthlyCostLimit` via `cost_per_1k_tokens`.
- Pass `{ isAiGenerated: true }` in `finalizeChat` auto-proposals.
- Fix `AiAgentView.tsx` JSONB `a.evidence` crash (stringify/structured renderer).
- Add dedicated `ai:admin` / `audit:read` RBAC permissions; grant scoped `ai:read`/`ai:write` to `Accountant`, `Bookkeeper`, `ProductionManager`, `Read-Only` per matrix.
- Add `FORCE ROW LEVEL SECURITY` to `ocr_extractions` in a new numbered migration.
- Fix `scheduler.ts` so `detectAnomalies` and `runPredictiveChecks` run on an independent cadence per active tenant.
- Wire the 4 ignored Master Settings (`ocrAutoCreateDraft`, `anomalyOverdueDaysThreshold`, `anomalyNegativeMarginAlert`, `aiMemoryAutoIndex`) or clearly mark/remove unimplemented toggles.
- Replace hardcoded `0.6` (`ocrService.ts:161`) and `0.10` (`aiFinancialGrounding.ts:560`) with configured getters.
- Fix `redesignService.ts:210–218` to use `fileVault.loadCompanyFileBuffer`.
- Fix `prepareChat` duplicate user message bug and add controlled, non-authoritative assistant summary/follow-up context.
- Route `aiMemoryService` embeddings through `reserveAttempt`/`settleAttempt`.
- Fix `AiIntelligencePanels.tsx` empty Gemini key discovery mismatch and resolve `GEMINI_API_KEY` env probe inconsistency.
- Switch Gemini API key transport from URL query string to `x-goog-api-key` header.
- Clean up / deprecate unused `aiService.chat()` & `assertWithinBudget()` and dead `start_workflow`/`propose_journal` stubs (or scope them into Phase 4).

### Phase 2 — Tool-Calling Orchestrator & Multi-Domain Grounding
- Introduce a typed `AiToolRegistry` wrapping existing `aiFinancialGrounding` queries (refactored from monolithic `if/else` into composable domain tools) + `biForecastingService` + comparative period resolver (`this month vs last month`, `YoY`, `QoQ`).
- Add bounded multi-step tool loop in `aiProvider.ts` (preserving outside-tx D-06 isolation & per-step token/cost reservation).
- Extend `aiClaimVerifier.ts` to verify claims assembled across multiple tool calls.
- Upgrade `AiAgentView.tsx` with clickable citation links (`RecordNumberLink`), structured tables/KPI cards, and optional SSE streaming.

### Phase 3 — Specialist Printing/ERP Intelligence & Contextual UI
- Expose deterministic printing engines (paper calculation, toner costing, imposition, press capacity/scheduling, exam contract status) as read-only tools.
- Add specialist prompt/tool profiles (Financial Controller, Estimating, Production & Scheduling, Procurement & Inventory, Customer Intelligence).
- Expand `AiAssistPanel` (with persistent `conversationId` and structured entity context) across Invoices, Quotes, Sales Orders, Printing Jobs, Exams, Inventory, Banking, and GL views.

### Phase 4 — Multi-Step Workflow Execution & Approval Engine
- Implement structured multi-step workflow proposals (e.g., exam job readiness kit, low-stock procurement draft batch, overdue AR follow-up pack) with step-level maker-checker approval and rollback/compensation notes.
- Implement real execution handlers (or formally remove stubs) for `start_workflow` and `propose_journal`.
- Wire `AiDocumentOcrModal` `"Post Document"` action to real draft vendor bill/receipt creation + PDF support + unified fallback provider.

### Phase 5 — Unified Proactive Alerting & Predictive Explanations
- Upgrade `ai_anomaly_alerts` dedup to `(company_id, anomaly_type, entity_type, entity_id)` with severity escalation, stale-data refresh, and snooze/resolve audit history.
- Generate grounded natural-language explanations & recommended next actions for proactive alerts and BI forecasts.
- Add daily/weekly executive intelligence digest delivery via existing notification/email channels.

### Phase 6 — Cost Optimization, Model Routing & Hardening
- Add task-based model router (fast/low-cost tier for classification/extraction vs reasoning tier for financial analysis vs vision tier for OCR/redesign) with unified fallback policy across OCR, transcription, redesign, and invoice-propose.
- Evaluate removing or adopting `@google/genai` SDK intentionally.
- Remove plain-base64 legacy decryption fallback in `secretCrypto.ts` after verifying no legacy rows remain.
- Add conversation summarization for long threads and rate limiting on `POST /api/ai/models`.

---

## 11. Testing Requirements & Existing Test Inventory

### Existing Tests Found on Disk *(Not Executed During Read-Only Phase 0)*
- **Backend (`tests/ai/`, 24 files, `node:test`):**  
  `ai-action-execution.test.ts`, `ai-budget-accounting.test.ts`, `ai-budget-r2.test.ts`, `ai-budget-r4.test.ts`, `ai-controls.test.ts`, `ai-conversation-ownership.test.ts`, `ai-entity-resolution.test.ts`, `ai-financial-domains.test.ts`, `ai-grounding.test.ts`, `ai-injection.test.ts`, `ai-maker-checker.test.ts`, `ai-memory.test.ts`, `ai-migration-guard.test.ts`, `ai-operational-anomalies.test.ts`, `ai-predictive.test.ts`, `ai-provider-isolation.test.ts`, `ai-routes.test.ts`, `ai-sanitizer.test.ts`, `anthropic-provider.test.ts`, `ocr-eligibility-budget.test.ts`, `ocr-kinds-confidence.test.ts`, `ocr-receipt-quarantine.test.ts`, `ocr-text-reservation.test.ts`, `ocr-transaction-budget.test.ts`.
- **Frontend (Vitest + RTL):**  
  `src/components/views/AiAgentView.test.tsx` (currently covers only 2 unconfigured composer cases — no tests for Anomalies, Actions, Audit, or Settings tabs!), `src/components/views/smart-ops/TranscriptionRedesignTab.test.tsx`, `src/components/bi/BiDashboard.test.tsx`, `src/components/modals/NewInvoiceModal.test.tsx` (mocks `aiApi.proposeInvoice`).

### Required New Tests (Starting Phase 1)
1. **Cost cap enforcement test** (`reserveAttempt` rejects with 429 when `monthlyCostLimit` would be exceeded).
2. **Chat auto-proposal maker-checker test** (`finalizeChat` sets `created_by_ai = true` so requester can approve).
3. **RBAC matrix tests** (non-Admin roles can access permitted grounding domains while blocked from `/ai/config`, `/ai/budget`, `/ai/audit`, `/ai/retention/purge`).
4. **RLS `FORCE` migration guard test** covering `ocr_extractions`.
5. **Scheduler cadence test** confirming `detectAnomalies` & `runPredictiveChecks` fire for a tenant with zero reports/emails/notifications/recurring invoices.
6. **Memory reindex budget accounting test** confirming embedding calls reserve/settle tokens.
7. **`redesignService` `fileVault` test** verifying non-local (abstracted buffer) upload loading.
8. **`AiAgentView` Anomalies tab render test** verifying object JSONB `evidence` renders cleanly without throwing.
9. **Multi-turn `prepareChat` history test** verifying no duplicate current user message.
10. **Configured threshold tests** verifying `ocrService` duplicate hits and `aiFinancialGrounding` wastage honor Master Settings.

---

## 12. Risks & Technical Dependencies

| Risk | Severity | Mitigation |
|---|---|---|
| **Opening RBAC to non-Admin roles before splitting `ai:admin`** exposes API keys, budgets, and audit logs. | **High** | Gate admin routes with dedicated `ai:admin` / `audit:read` permissions in the **same PR** that expands `ai:read`/`ai:write`. |
| **Provider key decryption loss** if `TOTP_ENC_KEY` / `AUTH_SESSION_SECRET` rotates or runs on ephemeral FS. | **High** | Require explicit `TOTP_ENC_KEY` in production startup checks; audit before removing base64 fallback. |
| **Multi-step tool loops spiking token cost** when combined with unenforced `monthlyCostLimit`. | **High** | Complete Phase 1 cost cap enforcement + per-loop max-step ceiling before building Phase 2 tool calling. |
| **PGlite compatibility (`pgvector` unavailable)** for larger semantic memory stores. | **Medium** | Keep JS cosine similarity for PGlite dev/test; optionally gate `pgvector` behind a Postgres feature check later. |
| **Settings drift / user trust** from unimplemented toggles (`ocrAutoCreateDraft`, etc.) and OCR `"Post Document"` stub. | **Medium** | Wire or remove misleading controls in Phase 1 before expanding AI workflows. |
| **Live provider verification gap** (no live provider keys tested in Phase 0). | **Medium** | Run staged smoke tests against configured staging keys during Phase 1 sign-off. |

---

## 13. Exact Files & Components Likely to Require Changes (By Phase)

- **Phase 1 (Stabilization & Controls):**  
  `src/server/services/aiService.ts`, `src/server/services/aiProvider.ts`, `src/server/services/aiFinancialGrounding.ts`, `src/server/services/aiMemoryService.ts`, `src/server/services/ocrService.ts`, `src/server/services/redesignService.ts`, `src/server/services/secretCrypto.ts`, `src/server/routes/aiRoutes.ts`, `src/server/routes/settingsRoutes.ts`, `src/server/permissions.ts`, `src/server/scheduler.ts`, `src/components/views/AiAgentView.tsx`, `src/components/views/settings/AiIntelligencePanels.tsx`, `src/services/v2Api.ts`, `src/config/viewPermissions.ts`, new migration `db/migrations/XXXX_ocr_force_rls.up.sql` (+ `.down.sql`).
- **Phase 2 (Tool Orchestrator & Multi-Domain):**  
  New `src/server/services/aiToolRegistry.ts`, `src/server/services/aiOrchestrator.ts`; edits to `src/server/services/aiProvider.ts`, `src/server/services/aiFinancialGrounding.ts`, `src/server/services/aiClaimVerifier.ts`, `src/server/routes/aiRoutes.ts`, `src/components/views/AiAgentView.tsx`.
- **Phase 3 (Specialist Profiles & Contextual UI):**  
  New specialist profiles under `src/server/services/aiAgents/`; edits to `src/components/ai/AiAssistPanel.tsx` and target modals/views (Invoices, Quotes, Sales Orders, Printing Jobs, Exams, Inventory, Banking, GL).
- **Phase 4 (Workflow Engine & OCR Posting):**  
  `src/server/services/aiService.ts`, `src/components/modals/AiDocumentOcrModal.tsx`, `src/server/services/ocrService.ts`, `src/server/routes/ocrRoutes.ts`, new workflow plan migration(s).
- **Phase 5 (Unified Proactive Alerting):**  
  `src/server/services/aiService.ts`, `src/server/services/predictiveService.ts`, `src/server/scheduler.ts`, new dedup/escalation migration, `src/components/views/AiAgentView.tsx`.
- **Phase 6 (Model Routing, Cost & Cleanup):**  
  `src/server/services/aiProvider.ts`, `src/server/services/aiService.ts`, `src/server/services/secretCrypto.ts`, `package.json` (decision on `@google/genai`).

---

## 14. Clear Distinction: Existing Working Capabilities vs Proposed Future Improvements

| Already Working Today (Preserve & Evolve) | Proposed Future Improvements (Not Yet Built) |
|---|---|
| Multi-provider HTTP adapter (`openrouter`, `gemini`, `openai`, `anthropic`) with circuit breaker & chat fallback | Unified fallback across OCR/transcription/redesign/invoice-propose, task-based model router, streaming (SSE) |
| D-06 5-phase transaction-isolated chat with prompt sanitization & exact 4-dp claim verification | Multi-tool orchestrator, multi-domain reasoning, comparative period analysis, fixed follow-up context |
| Atomic token budget reservations & durable `system-recovery` attempt reconciliation | Enforced monetary cost cap (`monthlyCostLimit`), budgeted memory embeddings |
| Maker-checker `ai_proposed_actions` (`post_journal`, `create_quote_draft`, `create_invoice`) + server-priced invoice proposals | Fixed `isAiGenerated: true` on chat proposals, multi-step workflow execution plans, Authority Levels 1–4 |
| Vision OCR allowlist, SHA-256 dedup, total recomputation, transcription & exam redesign exports | PDF OCR upload, real `"Post Document"` draft creation, `fileVault` fix in redesign, `FORCE RLS` on `ocr_extractions` |
| Deterministic anomaly detection, 7 predictive checks, and `/api/bi/*` forecasting API | Reliable tenant scheduler cadence, per-entity alert dedup/escalation, AI-explained forecasts & executive digests |
| `AiAgentView`, `AiAssistPanel` (3 modals), Master Settings `#25`–`#28` | Fixed `<pre>{a.evidence}</pre>` render bug, scoped non-Admin RBAC, clickable citations, charts/tables, ERP-wide contextual AI |

---

*End of Phase 0 read-only audit report. Implementation should wait for review and approval of Phase 1 scope.*
