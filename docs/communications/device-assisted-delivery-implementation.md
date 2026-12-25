# Device-Assisted Communication Delivery Architecture — Implementation Report

## 1. Architecture Changes

The Unified Communication Engine retains its canonical message table, event ledger, RBAC guards, consent checks, and optional server-side provider adapters (SMTP and Twilio), while defaulting everyday employee-initiated messaging to **Mode A (Device-Assisted Communication)**.

- **Mode A (Default):** Prepares a validated message and platform-appropriate handoff URI (`wa.me`, `sms:`, `mailto:`), records a canonical `draft` message in `communications_messages`, and opens the employee's native messaging client for manual review and sending. Nothing is sent automatically.
- **Mode B (Optional):** Existing SMTP and Twilio adapters, webhook verification, retry logic, and delivery events remain intact and selectable when configured and permitted by company policy. Missing SMTP/Twilio credentials never block application startup or normal employee communication.
- **Shared isomorphic utilities:** `src/shared/deviceMessaging.ts` centralizes validation, URL building, SMS segment estimation, platform detection, status/mode formatting, and recipient PII masking.

## 2. Database Changes

Migration `db/migrations/0169_device_assisted_communications.up.sql` (with matching `.down.sql`) applies strictly additive, backward-compatible updates without rewriting historical delivery records:

- Expanded `communications_messages` `status` and `delivery_state` constraints to include `handed_off`, `user_confirmed_sent`, and `unknown` alongside existing states (`draft`, `queued`, `sending`, `prepared`, `whatsapp_opened`, `sent`, `delivered`, `read`, `failed`, `cancelled`, `undelivered`).
- Added `delivery_mode` (`device_assisted` | `provider` | `manual_record` | `inbound_provider` | `unspecified`, defaulting historical rows to `unspecified`), `handoff_channel`, `handoff_at`, `handoff_expires_at`, `handoff_metadata_json`, `confirmed_sent_by`, `confirmed_sent_at`, and `cc_recipients`.
- Added partial index `ix_comms_messages_handoff_expiry` and index `ix_comms_messages_delivery_mode`.
- Expanded immutable `communication_delivery_events.event_type` with `handed_off`, `handoff_unknown`, `handoff_fallback_copied`, `handoff_pdf_downloaded`, and `user_confirmed_sent`.
- Added `customer_contacts` controls: `preferred_channel`, `contact_category`, `phone_verified`, `email_verified`, and `is_active`, plus index `ix_customer_contacts_active`.

## 3. API Changes

- `GET /api/communications/providers` — returns honest provider readiness plus `defaultDeliveryMode`, `deviceAssistedEnabled`, and `providerDeliveryEnabled`.
- `GET /api/communications/policy` and `PUT /api/communications/policy` — reads and updates company-level communication policy (`companies:settings:write` RBAC). `saveCommunicationPolicy` now accepts `actorUserId` and writes a hash-chained `communications.policy.updated` entry to `audit_log` with changed fields and no customer PII.
- `POST /api/communications/device-handoff/prepare` — validates company policy, internal-workflow exclusion, E.164 phone / email / CC validation, consent/suppression checks, idempotency key reuse, and returns the safe handoff payload and canonical message record.
- `POST /api/communications/messages/:id/handoff` — records immutable device handoff lifecycle events (`handed_off`, `user_confirmed_sent`, `cancelled`, `unknown`, `fallback_copied`, `pdf_downloaded`) without ever setting `delivered_at` or overwriting verified provider evidence.
- `resolveCustomerRecipients` (`GET /api/communications/customers/:customerId/recipients`) — filters out inactive contacts (`is_active = FALSE`) and now includes a backward-compatible `name` alias alongside `contactName` so both `SendDocumentModal` and `TransactionCommunicationPrompt` display contact names correctly.
- **Scheduler (`src/server/scheduler.ts`)** — wired `expireStaleDeviceHandoffs(tx, companyId)` into the tenant tick so expired abandoned `handed_off` / `whatsapp_opened` records transition to `unknown` (never `cancelled` or `sent`).

## 4. UI Changes

- **`src/components/communications/InboxView.tsx`** — displays delivery mode and optional provider statuses (fixed blank provider label by falling back from `p.label` to explicit `Email (SMTP)`, `WhatsApp (Twilio)`, and `SMS (Twilio)` labels), hosts the Company Communication Policy editor with `5–1,440` minute stale handoff expiry alignment and corrected `WhatsApp` / `SMS` / `Email` casing, and exposes row-level confirmation/outcome controls.
- **`src/components/customers/CustomerContactsTab.tsx`** — exposed `preferredChannel`, `contactCategory`, `phoneVerified`, `emailVerified`, and `isActive` on both contact cards (status badges) and the add/edit modal.
- **`src/components/communications/TransactionCommunicationPrompt.tsx`** — added optional `onDownloadPdf` prop, a direct **Download PDF** button in the email manual-attachment banner, and `pdf_downloaded` audit event recording alongside copy-message, copy-recipient, schedule/remind-later, and privacy disclosure controls.
- **`src/components/modals/SendDocumentModal.tsx`** — already supports Mode A device handoff by default, manual email PDF download with `pdf_downloaded` event logging, copy fallbacks, and optional Mode B server-side provider dispatch when configured.

## 5. WhatsApp Implementation

- Normalizes local and international numbers to E.164 using company country context via `buildWhatsAppHandoffUrl` / `buildWhatsAppConversationUrl`.
- Rejects invalid phone numbers before link creation.
- Builds `https://wa.me/<digits>?text=<encoded>` URLs using `encodeURIComponent`.
- Opens WhatsApp Web / native app for manual review and send; never sends automatically.
- Provides Copy Message and Copy Recipient fallbacks with audit logging (`handoff_fallback_copied`).

## 6. SMS Implementation

- Normalizes numbers to E.164 and builds RFC-compliant `sms:` URIs with platform-aware separators (`&body=` on iOS, `?body=` on Android/desktop).
- Detects platform (`ios`, `android`, `desktop`, `unknown`) and recommends copy fallbacks on desktop browsers where no SMS handler may exist.
- Estimates GSM-7 / Unicode segment counts via `estimateSmsSegments` and warns staff on multi-segment drafts.

## 7. Email Implementation

- Validates recipient and comma/semicolon-separated CC lists and strips CR/LF characters from subjects to prevent header injection.
- Builds `mailto:` URLs per RFC 6068 (keeping literal `@` in the recipient addr-spec and using `encodeURIComponent` for `%20` spaces rather than `+`).
- Warns when URL length exceeds `1,800` characters (`MAILTO_SAFE_MAX_LENGTH`).
- Explicitly states that `mailto:` cannot attach PDFs automatically and provides direct PDF download and copy fallbacks.

## 8. Communication Status Model

| Status | Meaning |
| --- | --- |
| Draft (`draft` / `prepared`) | Message prepared in Prime ERP |
| Handed Off (`handed_off` / `whatsapp_opened`) | External messaging app opened; sending not confirmed |
| User Confirmed Sent (`user_confirmed_sent`) | Employee confirmed pressing Send (`confirmed_sent_by` / `confirmed_sent_at` recorded; `delivered_at` remains `NULL`) |
| Cancelled (`cancelled`) | Employee explicitly cancelled the send |
| Unknown (`unknown`) | Window closed or handoff expired without employee confirmation |
| Delivered / Read / Failed / Undelivered | Established exclusively by genuine provider delivery evidence |

## 9. Security and Privacy Controls

- **RBAC & CSRF:** Policy updates require `companies:settings:write`; handoff routes inherit company scoping, authentication, and CSRF middleware.
- **Consent & Suppression:** Checked server-side before handoff URL generation; `do_not_contact`, suppressions, and missing marketing opt-in return `422`.
- **Internal workflow isolation:** `bill`, `supplier_bill`, `journal_entry`, and `general_journal` are blocked from customer-facing handoffs (`400 DISALLOWED_TRANSACTION_COMM`).
- **Audit & PII minimization:** Recipients are masked via `maskEmailForAudit` (`a***@domain`) and `maskPhoneForAudit` (`+265***666`), and raw message bodies are excluded from handoff delivery event payloads. Policy updates write hash-chained entries to `audit_log`.
- **Anti-fabrication guards:** Device-assisted records cannot be promoted to `delivered`/`read`/`sent` through UI state updates.

## 10. Test Results

- `npx --yes tsx tests/communications/device-assisted-delivery.test.ts` — **PASS** (pure URL/validation/masking helpers, API/DB lifecycle, idempotency, stale expiry, suppressions, marketing consent, timeline distinction, policy enforcement, and `communications.policy.updated` audit log).
- `npx --yes tsx tests/communications/unified-comms.test.ts` — **PASS**.
- `npx --yes tsx tests/communications/phase2-validation.test.ts` — **PASS**.
- `npx --yes tsx tests/security/whatsapp-delivery.test.ts` — **PASS**.
- `npx --yes tsx tests/customer-intelligence/phase3-intelligence.test.ts` — **PASS**.
- `npx --yes tsx tests/enterprise-intelligence/phase4-enterprise.test.ts` — **PASS (16/16)**.
- `npx --yes tsx tests/phase5/production-readiness.test.ts` — **PASS (12/12)**.
- `npx --yes vitest run src/shared/whatsapp.test.ts src/services/whatsappDelivery.test.ts` — **PASS (12/12)**.
- `npm run test:node-src` — **PASS (10/10)**.

## 11. Build and TypeScript Results

- `npm run lint` (`tsc --noEmit`) — **PASS (0 errors)** (resolved pre-existing errors in `communicationsRoutes.ts` and `tests/communications/device-assisted-delivery.test.ts`).
- `compile_applet` (`vite build` + `esbuild` server bundle) — **PASS**.

## 12. Browser Acceptance Results

Verified via headless Chromium (`playwright-cli`) against `http://localhost:3000`:

- **Login & Dashboard** (desktop `1440x900` and mobile `390x844`): rendered cleanly with zero console errors, zero warnings, and no horizontal overflow.
- **Communications Inbox → Txn Defaults** (`#/workspace/communications-inbox`): confirmed `Device-Assisted (Default)`, policy controls, `5–1,440` minute expiry limit, and mobile layout (`mobileOverflow: false`). Caught and fixed missing provider channel labels in the status bar (`: Not configured`) and `Whatsapp`/`Sms` casing.
- **Customers → Contacts → Add contact modal**: confirmed `Preferred channel`, `Contact category`, `Primary contact`, `Active contact`, `Contact verified`, `Phone verified`, and `Email verified` render cleanly.

## 13. Remaining Limitations

- Opening native `wa.me`, `sms:`, or `mailto:` handlers cannot be automated end-to-end inside headless Linux Chromium without OS app handlers; protocol launch behavior relies on unit-tested URI generation and device copy/download fallbacks.
- `mailto:` cannot attach PDFs automatically across mail clients; employees must download the PDF and attach it manually before sending.
- Device-assisted messaging cannot synchronize inbound replies or read private WhatsApp/SMS conversations; inbound sync remains tied to optional configured providers.
- Bulk marketing campaigns should continue using configured server-side providers rather than device URL handoffs.
