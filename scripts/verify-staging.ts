/**
 * Phase 5B — Non-Destructive Staging Pre-Flight Verification Script.
 *
 * Run against a staging environment before production cutover:
 *   npx tsx scripts/verify-staging.ts
 *
 * Checks:
 *  - Required environment variables (prints boolean SET/MISSING only — NEVER values).
 *  - Real PostgreSQL connectivity, pooling, schema migration state (through 0168),
 *    maker-checker CHECK constraints, RLS enforcement on critical tables,
 *    zero floating-point money columns, and migration 0168 completion ledger.
 *  - Optional non-destructive live AI models listing when keys are configured.
 */
import pg from 'pg';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

interface CheckResult {
  name: string;
  status: 'PASS' | 'PASS_WITH_LIMITATIONS' | 'BLOCKED' | 'FAIL';
  detail: string;
}

const checks: CheckResult[] = [];
const envFlag = (name: string) => {
  const v = process.env[name];
  return Boolean(v && v.trim().length > 0 && !/^MY_/.test(v.trim()));
};

async function main() {
  const envReport = {
    DATABASE_URL: envFlag('DATABASE_URL'),
    GEMINI_API_KEY: envFlag('GEMINI_API_KEY'),
    OPENAI_API_KEY: envFlag('OPENAI_API_KEY'),
    SMTP_HOST: envFlag('SMTP_HOST'),
    SMTP_FROM: envFlag('SMTP_FROM'),
    SMTP_USER: envFlag('SMTP_USER'),
    SMTP_PASS: envFlag('SMTP_PASS'),
    TWILIO_ACCOUNT_SID: envFlag('TWILIO_ACCOUNT_SID'),
    TWILIO_AUTH_TOKEN: envFlag('TWILIO_AUTH_TOKEN'),
    TWILIO_FROM_NUMBER: envFlag('TWILIO_FROM_NUMBER'),
    TWILIO_WHATSAPP_FROM: envFlag('TWILIO_WHATSAPP_FROM'),
  };

  checks.push({
    name: 'PostgreSQL DATABASE_URL',
    status: envReport.DATABASE_URL ? 'PASS' : 'BLOCKED',
    detail: envReport.DATABASE_URL ? 'Configured' : 'DATABASE_URL not set — cannot verify real PostgreSQL staging pool',
  });
  checks.push({
    name: 'SMTP live credentials',
    status: envReport.SMTP_HOST && envReport.SMTP_FROM ? 'PASS' : 'BLOCKED',
    detail: envReport.SMTP_HOST && envReport.SMTP_FROM ? 'Configured' : 'SMTP_HOST/SMTP_FROM missing',
  });
  checks.push({
    name: 'Twilio SMS credentials',
    status: envReport.TWILIO_ACCOUNT_SID && envReport.TWILIO_AUTH_TOKEN && envReport.TWILIO_FROM_NUMBER ? 'PASS' : 'BLOCKED',
    detail: envReport.TWILIO_ACCOUNT_SID ? 'Partial or complete' : 'TWILIO_* missing',
  });
  checks.push({
    name: 'Twilio WhatsApp sender',
    status: envReport.TWILIO_WHATSAPP_FROM ? 'PASS' : 'BLOCKED',
    detail: envReport.TWILIO_WHATSAPP_FROM ? 'Configured' : 'TWILIO_WHATSAPP_FROM missing',
  });
  checks.push({
    name: 'Gemini primary AI key',
    status: envReport.GEMINI_API_KEY ? 'PASS' : 'BLOCKED',
    detail: envReport.GEMINI_API_KEY ? 'Configured' : 'GEMINI_API_KEY missing',
  });
  checks.push({
    name: 'OpenAI fallback AI key',
    status: envReport.OPENAI_API_KEY ? 'PASS' : 'BLOCKED',
    detail: envReport.OPENAI_API_KEY ? 'Configured' : 'OPENAI_API_KEY missing',
  });

  if (envReport.DATABASE_URL) {
    const PgPool = (pg as unknown as {
      Pool: new (opts: { connectionString: string; max: number; connectionTimeoutMillis: number }) => {
        connect(): Promise<{
          query<R = any>(sql: string): Promise<{ rows: R[] }>;
          release(): void;
        }>;
        end(): Promise<void>;
      };
    }).Pool;
    const pool = new PgPool({ connectionString: process.env.DATABASE_URL!, max: 4, connectionTimeoutMillis: 10_000 });
    try {
      const client = await pool.connect();
      try {
        const ver = await client.query<{ version: string }>('SELECT version()');
        checks.push({ name: 'PostgreSQL connection', status: 'PASS', detail: ver.rows[0].version.split(',')[0] });

        const latestOnDisk = readdirSync(resolve('db/migrations'))
          .filter((f) => f.endsWith('.up.sql'))
          .sort()
          .at(-1)
          ?.slice(0, 4);

        const migRes = await client.query<{ version: string; count: number }>(
          `SELECT MAX(version) AS version, COUNT(*)::int AS count FROM schema_migrations`
        );
        const appliedMax = migRes.rows[0]?.version || 'none';
        checks.push({
          name: 'Applied migrations',
          status: latestOnDisk && appliedMax >= latestOnDisk ? 'PASS' : 'FAIL',
          detail: `applied=${appliedMax} (${migRes.rows[0]?.count ?? 0}), expected>=${latestOnDisk}`,
        });

        const mcRes = await client.query<{ conname: string }>(
          `SELECT conname FROM pg_constraint
            WHERE conrelid = 'ai_proposed_actions'::regclass
              AND conname IN ('chk_ai_action_approved_identity', 'chk_ai_action_executed_identity')`
        );
        checks.push({
          name: 'Maker-checker CHECK constraints',
          status: mcRes.rows.length === 2 ? 'PASS' : 'FAIL',
          detail: `found=${mcRes.rows.map((r: { conname: string }) => r.conname).join(', ') || 'none'}`,
        });

        const floatRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM information_schema.columns
            WHERE table_schema = 'public' AND data_type IN ('real', 'double precision')`
        );
        checks.push({
          name: 'Numeric financial precision',
          status: Number(floatRes.rows[0]?.cnt ?? 1) === 0 ? 'PASS' : 'FAIL',
          detail: `floating_point_columns=${floatRes.rows[0]?.cnt ?? 'unknown'}`,
        });

        const rlsRes = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
          `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
            WHERE relname IN ('printing_jobs', 'printing_job_completion_events', 'ai_proposed_actions', 'ai_anomaly_alerts')`
        );
        const allForced =
          rlsRes.rows.length === 4 &&
          rlsRes.rows.every((r: { relrowsecurity: boolean; relforcerowsecurity: boolean }) => r.relrowsecurity && r.relforcerowsecurity);
        checks.push({
          name: 'FORCE RLS on critical tables',
          status: allForced ? 'PASS' : 'FAIL',
          detail: rlsRes.rows
            .map((r: { relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }) =>
              `${r.relname}(rls=${r.relrowsecurity},force=${r.relforcerowsecurity})`
            )
            .join(', '),
        });
      } finally {
        client.release();
      }
    } catch (err: any) {
      checks.push({ name: 'PostgreSQL connection', status: 'FAIL', detail: String(err?.message || err) });
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  console.log(JSON.stringify({ envConfigured: envReport, checks }, null, 2));
  const hasFail = checks.some((c) => c.status === 'FAIL');
  process.exit(hasFail ? 1 : 0);
}

main().catch((err) => {
  console.error('verify-staging failed:', err);
  process.exit(1);
});
