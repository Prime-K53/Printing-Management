# Phase 5B — Staging Cutover & Rollback Runbook

## 1. Required Staging Secrets & Environment Variables

Set these in your staging secret manager (never commit values or print them in logs):

- `DATABASE_URL` — PostgreSQL 15+ staging connection string (dedicated staging DB, never production).
- `APP_SECRET_ENCRYPTION_KEY` — AES-256 key used by `secretCrypto.ts` for encrypted AI/comms credentials.
- `GEMINI_API_KEY` — Primary AI provider key.
- `OPENAI_API_KEY` — Optional fallback AI provider key.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — Dedicated staging email relay.
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `TWILIO_WHATSAPP_FROM` — Dedicated Twilio staging credentials.

Run non-destructive pre-flight verification:

```bash
npx tsx scripts/verify-staging.ts
```

## 2. Database Migration & Backup Procedure

1. Take a pre-cutover backup before applying migrations:
   ```bash
   pg_dump --format=custom --no-owner --file=staging_pre_0168.dump "$DATABASE_URL"
   ```
2. Apply migrations through `0168_printing_job_completion_events.up.sql` and verify idempotency (re-run produces zero pending changes).
3. Verify critical invariants:
   - `ai_proposed_actions` retains `chk_ai_action_approved_identity` and `chk_ai_action_executed_identity`.
   - `printing_jobs.completed_at` is **NULL** for legacy completed jobs (never inferred from `updated_at`).
   - `printing_job_completion_events` has `FORCE ROW LEVEL SECURITY` and blocks `UPDATE`/`DELETE`.
   - `pms_app_role` has `SELECT, INSERT` only on `printing_job_completion_events`.
4. Isolated rollback test (staging only):
   - Apply `0168_printing_job_completion_events.down.sql`, confirm clean removal, then re-apply `.up.sql`.
5. Restore drill:
   ```bash
   pg_restore --clean --if-exists --dbname="$ISOLATED_RESTORE_DB_URL" staging_pre_0168.dump
   ```

## 3. Multi-Instance Concurrency Verification

Launch two app instances on separate ports (`PORT=3001`, `PORT=3002`) pointing at the same staging `DATABASE_URL`:
- Trigger simultaneous enterprise monitoring sweeps — verify zero duplicate open `ai_anomaly_alerts` rows.
- Send competing `POST /api/ai/actions/:id/approve` requests from two distinct authorized admins — verify exactly one HTTP `200` and one conflict/rejection.
- Attempt duplicate `execute` and stale lease recovery after killing one worker mid-run.

## 4. Live Communications Verification (Authorized Test Recipients Only)

- Send test Email (SMTP), SMS (Twilio), and WhatsApp (if sender approved) strictly to explicitly authorized internal test recipients.
- Verify provider acceptance vs delivery status webhook progression separately.
- Verify invalid webhook signatures return HTTP `401`/`403` and do not mutate delivery state.
- Verify consent withdrawal & suppression lists block outbound sends.

## 5. Production Cutover & Rollback Plan

1. Verify all `BLOCKED` staging gates turn `PASS` in the Go/No-Go report.
2. Freeze schema changes, take verified `pg_dump`, run rolling deploy of new app build + migrations through `0168`.
3. Run smoke tests: `/api/health`, unauthenticated `401` on intelligence routes, admin login, Customer 360, Action Centre, Operations Health.
4. Rollback trigger: any 5xx spike, migration failure, maker-checker regression, or duplicate execution. Roll back app container image first; only run `0168.down.sql` if no new `printing_job_completion_events` audit rows must be retained (otherwise restore pre-cutover dump).
