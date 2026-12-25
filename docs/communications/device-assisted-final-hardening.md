# Device-Assisted Communication Delivery Architecture — Final Hardening Report

**Date:** 2026-12-25  
**Scope:** Remediation of the two defects identified in `docs/communications/device-assisted-final-acceptance.md` only.  
**Final Verdict:** **PASS WITH LIMITATIONS**  
*(All automated hardening, concurrency, fallback-copy audit, security, TypeScript, and production build checks passed. Physical-device native handoffs and real OS clipboard behavior remain untested because this environment is headless Linux.)*

---

## 1. Defects Remediated

### Defect 1 — Permanent, Race-Safe Employee Confirmation Attribution
**Root cause:** In `src/server/services/communicationsService.ts` (`recordDeviceHandoffEvent`), the `user_confirmed_sent` branch used `confirmed_sent_by = COALESCE($3::BIGINT, confirmed_sent_by)` without checking whether a confirmation was already recorded, allowing a different authorized employee to overwrite `confirmed_sent_by` while `confirmed_sent_at` stayed unchanged, and allowing non-confirmation handoff actions (`handed_off`, `cancelled`, `unknown`) to regress an already-confirmed record.

**Fix implemented:**
- Within the existing `FOR UPDATE` row-locked transaction in `recordDeviceHandoffEvent`:
  - Treated any message where `status === 'user_confirmed_sent'`, `confirmed_sent_at IS NOT NULL`, or `confirmed_sent_by IS NOT NULL` as permanently confirmed.
  - Rejected `handed_off`, `cancelled`, and `unknown` transitions on an already-confirmed message with HTTP `409` (`CONFIRMATION_ALREADY_RECORDED`).
  - For `user_confirmed_sent`:
    - Repeated confirmation by the **same** employee returns the persisted message idempotently (HTTP `200`) with original `confirmed_sent_by` and `confirmed_sent_at` unchanged and **no duplicate** `user_confirmed_sent` delivery event.
    - Confirmation attempt by a **different** authorized employee (or attempting to assign an actor when `confirmed_sent_at` is already recorded with null `confirmed_sent_by`) throws HTTP `409` (`CONFIRMATION_ALREADY_RECORDED`), leaving database state untouched.
  - Replaced the unconditional update with an atomic conditional `UPDATE ... WHERE company_id = $1 AND id = $2 AND status <> 'user_confirmed_sent' AND confirmed_sent_at IS NULL AND confirmed_sent_by IS NULL AND status NOT IN ('delivered', 'read', 'sent') RETURNING id`.
  - If `RETURNING id` yields `0` rows (concurrent confirmation or provider-evidence advancement), re-reads under `FOR UPDATE` and enforces the exact same `INVALID_TRANSITION` / `CONFIRMATION_ALREADY_RECORDED` / same-user idempotency rules.
  - Never sets `delivered_at` (remains `NULL` without genuine provider evidence).
  - Informational fallback events (`fallback_copied`, `pdf_downloaded`) remain allowed before the confirmation guard and never mutate message status.

### Defect 2 — Consistent, Clipboard-First, PII-Free Fallback-Copy Auditing
**Root cause:** In `src/components/modals/SendDocumentModal.tsx`, only `handleCopyRecipient` logged `fallback_copied`; `handleCopy` (message text) and `handleCopyShareLink` did not. In `src/components/communications/InboxView.tsx`, the `lastLaunchFallback` banner displayed only a link button with no inline copy-message, copy-recipient, or copy-link fallback actions and did not track the message ID for fallback-copy auditing.

**Fix implemented:**
- Added a shared, pure helper in `src/shared/deviceMessaging.ts`:
  - `FallbackCopyKind`: `'message' | 'recipient' | 'handoff_url' | 'share_link'`
  - `buildFallbackCopyDetail(kind, channel)`: emits strictly non-PII labels (e.g., `"Copied whatsapp message text fallback"`, `"Copied email recipient fallback"`, `"Copied sms fallback handoff link"`) with zero message body, phone number, email address, or tokenized URL text.
  - `performFallbackCopy(options)`: validates non-empty text, writes to clipboard **first**, returns `{ ok: false, auditRecorded: false }` without emitting any event if clipboard write fails or is unavailable, and emits **at most one** `fallback_copied` event only when clipboard succeeds and a positive persisted `messageId` is present.
- Updated **active UI** `src/components/modals/SendDocumentModal.tsx`:
  - Resolved canonical message ID across both device handoffs and WhatsApp deliveries: `deviceHandoff?.message.id ?? activeDelivery?.communicationMessageId ?? null`.
  - Routed `handleCopy`, `handleCopyRecipient`, `handleCopyShareLink`, and new `handleCopyLaunchUrl` through `performFallbackCopy` with an in-flight `Set<FallbackCopyKind>` ref guard to prevent duplicate events from rapid double-clicks.
  - Added `Copy Recipient` and `Copy Link` buttons alongside `Copy Message` inside both the active device-handoff panel and the launch-failure (`unavailableNotice`) fallback banner.
- Updated **active UI** `src/components/communications/InboxView.tsx`:
  - Extended `lastLaunchFallback` state with `messageId` (from `prepared.message.id` or `result.delivery?.communicationMessageId ?? null`), `channel`, `recipient`, and `body` (captured in memory before clearing `sendForm`, never sent in audit event payloads).
  - Added `Copy message`, `Copy recipient`, `Copy link`, and dismiss (`X`) buttons inside the `lastLaunchFallback` banner, each routed through `performFallbackCopy` with an in-flight `Set<FallbackCopyKind>` ref guard.
- Aligned reusable component `src/components/communications/TransactionCommunicationPrompt.tsx` with `performFallbackCopy` and the same in-flight duplicate guard to prevent drift.

---

## 2. Files Changed

| File | Type | Change Summary |
|---|---|---|
| `src/server/services/communicationsService.ts` | Backend | Made `user_confirmed_sent` attribution permanent, atomic, non-regressing, and race-safe under `FOR UPDATE` + conditional `UPDATE ... RETURNING id`. |
| `src/shared/deviceMessaging.ts` | Shared | Added `FallbackCopyKind`, `buildFallbackCopyDetail`, and `performFallbackCopy`. |
| `src/components/modals/SendDocumentModal.tsx` | Active UI | Unified all copy fallbacks on `performFallbackCopy` with `deviceHandoff?.message.id ?? activeDelivery?.communicationMessageId ?? null`, in-flight duplicate guard, and fallback-panel copy buttons. |
| `src/components/communications/InboxView.tsx` | Active UI | Added `messageId`/`channel`/`recipient`/`body` tracking on `lastLaunchFallback` and audited `Copy message`, `Copy recipient`, `Copy link`, and dismiss buttons. |
| `src/components/communications/TransactionCommunicationPrompt.tsx` | Shared UI (currently unmounted) | Reused `performFallbackCopy` and in-flight duplicate guard for consistency. |
| `tests/communications/device-assisted-delivery.test.ts` | Tests | Added pure helper and live API/DB regression tests for confirmation attribution, concurrent confirmation race, non-regression, clipboard success/failure, PII-free payloads, and unchanged status. |

**Migration changes:** None (`0169` unchanged; no new migrations added).  
**Production data:** Unchanged.  
**Optional SMTP/Twilio adapters:** Retained and optional; no credentials provisioned.  
**Default delivery mode:** Unchanged (`device_assisted`).  
**Phase 6:** Not started.

---

## 3. Regression Tests Added (`tests/communications/device-assisted-delivery.test.ts`)

| Test Coverage | Verification |
|---|---|
| Same-employee repeated confirmation | Returned `200`, preserved exact `confirmedSentBy` and `confirmedSentAt`, `deliveredAt === null`, and kept `user_confirmed_sent` event count strictly `1`. |
| Different authorized employee confirmation after first confirmation | Second Administrator received `409 CONFIRMATION_ALREADY_RECORDED`; original confirmer, timestamp, and event count (`1`) remained unchanged. |
| Regression attempts after confirmation (`handed_off`, `cancelled`, `unknown`) | All three rejected with `409`; status stayed `user_confirmed_sent`, `deliveredAt === null`. |
| Concurrent confirmation race (`Promise.all` of 2 authorized Administrators) | Exactly one request returned `200` and the other returned `409 CONFIRMATION_ALREADY_RECORDED`; final DB row attributed to winning actor with strictly `1` `user_confirmed_sent` event and `deliveredAt === null`. |
| No false `Delivered` transition | Verified `deliveredAt === null` across all confirmations and copy fallbacks, plus existing `400` rejections on `/state` for `delivered`, `read`, `undelivered`, and `sent`. |
| Successful message-text copy (`performFallbackCopy` unit + live API) | Produced exactly `1` `handoff_fallback_copied` event; no message body in audit detail or event JSON; status remained `handed_off`. |
| Successful recipient copy (`performFallbackCopy` unit + live API) | Produced exactly `1` `handoff_fallback_copied` event; no unmasked phone/email in audit detail or event JSON; status remained `handed_off`. |
| Clipboard failure (`performFallbackCopy` unit + live API) | Returned `{ ok: false, auditRecorded: false }` and produced `0` audit events. |
| Empty text / missing `messageId` fallback copy | Empty text returned `{ ok: false, auditRecorded: false }` (0 events); missing `messageId` succeeded clipboard-wise (`{ ok: true, auditRecorded: false }`, 0 events). |
| Fallback URL & share link audit detail helpers | Verified non-PII detail strings contain no raw URLs, tokens, phone numbers, emails, or message bodies. |

---

## 4. Verification Results

### Automated Checks Executed
| Check | Command / Tool | Result |
|---|---|---|
| Production build (Vite client + esbuild server) | `compile_applet` | **PASS** |
| TypeScript check | `lint_applet` (`tsc --noEmit`) | **PASS** (0 errors) |
| Device-assisted delivery & hardening suite | `npx --yes tsx tests/communications/device-assisted-delivery.test.ts` | **PASS** |
| Unified communications integration suite | `npx --yes tsx tests/communications/unified-comms.test.ts` | **PASS** |
| Phase 2 validation suite | `npx --yes tsx tests/communications/phase2-validation.test.ts` | **PASS** |
| WhatsApp delivery & security suite | `npx --yes tsx tests/security/whatsapp-delivery.test.ts` | **PASS** |
| WhatsApp unit tests (Vitest) | `npx --yes vitest run src/shared/whatsapp.test.ts src/services/whatsappDelivery.test.ts` | **PASS** (12/12) |
| Pure Node math unit tests | `npm run test:node-src` | **PASS** (10/10) |
| Dev server restart & health check | `restart_dev_server` + `GET /api/health` | **PASS** (`status: ok`, `database: ok`) |
| Headless Chromium smoke check (read-only) | `playwright-cli` on `#/workspace/communications-inbox` | **PASS** (rendered cleanly, 0 console errors, 0 warnings) |

### Not Tested / Limitations
- **Physical-device native handoffs (NOT TESTED):** Native WhatsApp, SMS (`&body=` on iOS / `?body=` on Android), and OS mail client launches were **not** tested on physical Android, iOS, Windows, or macOS devices.
- **Interactive browser clipboard UX (NOT TESTED):** Real OS clipboard copy/paste permissions and blocked-popup recovery across physical desktop/mobile browsers were not interactively exercised; clipboard success/failure semantics were verified via automated tests of `performFallbackCopy` and live API calls.
- **Live external provider network delivery (NOT TESTED):** SMTP and Twilio network handshakes were intentionally not executed (no credentials provisioned).
- **Concurrent confirmation note:** Automated concurrency testing executed against in-memory PGlite using two simultaneous HTTP requests; PostgreSQL multi-connection contention uses the exact same `FOR UPDATE` + conditional `UPDATE ... WHERE confirmed_sent_at IS NULL AND confirmed_sent_by IS NULL` SQL semantics.
- **Administrative correction workflow:** By design, no silent overwrite exists; if an organization later needs to correct an erroneous confirmation, that should be implemented as a separately authorized and audited administrative action.
