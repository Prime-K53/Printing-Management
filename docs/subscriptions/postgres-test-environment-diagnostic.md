# PrintFlow Manager — PostgreSQL Test Environment Diagnostic (Read-Only)

**Date:** 2026-12-25  
**Mode:** Strictly read-only diagnostic. No secrets or connection strings were printed, no external databases were contacted, no concurrency tests were run, and no application code, migrations, records, or configuration files were modified.

---

## Summary Answer

- **Is `TEST_POSTGRES_URL` visible?** **YES — in the managed dev server process (`npm run dev` / `tsx src/server/entry.ts`), and NO — in the standalone shell/test runner environment.**
- **Which execution environment is missing it?** The standalone **agent shell / terminal test runner** (`run_command`), which does **not** inherit custom project secrets configured in Google AI Studio Secrets.
- **Is it exposed to the frontend/applet?** **NO.** `VITE_TEST_POSTGRES_URL` is absent, and `grep` confirms zero references to `TEST_POSTGRES_URL` in `src/`, `vite.config.ts`, or `index.html`.
- **Can the current environment reach an external PostgreSQL server?** **UNVERIFIED (not tested, per instructions).** Both environments configure `HTTP_PROXY` / `HTTPS_PROXY` (`http` scheme) with `NODE_USE_ENV_PROXY=1`; standard `pg` (node-postgres) opens raw TCP sockets (ports `5432`/`6543`) and does not automatically traverse HTTP proxies. Whether direct TCP egress is permitted cannot be confirmed without a controlled connection test.

---

## 1. Environment Variable Presence (Keys Only — Zero Values Printed)

| Variable Name | Dev Server Process (`PID 3921 / 3922 / 3934`) | Standalone Shell Runner (`run_command`) |
| --- | --- | --- |
| `TEST_POSTGRES_URL` | **PRESENT** | **ABSENT** |
| `SUPABASE_URL` | **PRESENT** | **ABSENT** |
| `GEMINI_API_KEY` | **PRESENT** | **PRESENT** |
| `DATABASE_URL` | **ABSENT** | **ABSENT** |
| `SUPABASE_DB_URL` | **ABSENT** | **ABSENT** |
| `PGHOST` | **ABSENT** | **ABSENT** |
| `VITE_TEST_POSTGRES_URL` | **ABSENT** | **ABSENT** |
| `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` | **PRESENT** | **PRESENT** |
| `NODE_USE_ENV_PROXY` | **PRESENT** (`1`) | **PRESENT** (`1`) |

Process chain observed for the running dev server:
- `PID 3909`: `npm run dev` (started by the platform supervisor)
- `PID 3921`: `sh -c tsx src/server/entry.ts --port 3000 --host 0.0.0.0`
- `PID 3922`: `node .../tsx src/server/entry.ts --port 3000 --host 0.0.0.0`
- `PID 3934`: `/usr/local/bin/node ...` (backend runtime executing `src/server/entry.ts`)

Both environments are separate:
- The **dev server process** receives Google AI Studio custom project secrets (`TEST_POSTGRES_URL`, `SUPABASE_URL`) in addition to platform runtime variables (`GEMINI_API_KEY`, `APP_URL`, proxy settings, etc.).
- The **standalone shell test runner** (`run_command`) receives **only** the base platform environment (`GEMINI_API_KEY`, `APP_URL`, proxy settings, etc.) and **omits** custom project secrets (`TEST_POSTGRES_URL`, `SUPABASE_URL`).

No `.env`, `.env.local`, `.env.development`, or `.env.test` file exists in the workspace. `.gitignore` already ignores `.env*` while keeping `!.env.example`.

---

## 2. Why the Previous Test Run Reported `TEST_POSTGRES_URL` Unset

`tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` reads `process.env.TEST_POSTGRES_URL` inside a standalone `npx tsx ...` command launched by `run_command`. Because `run_command` does **not** inherit custom AI Studio project secrets (unlike the managed `npm run dev` backend process), `process.env.TEST_POSTGRES_URL` evaluated to empty and the test safely printed `SKIPPED`.

The secret **is** configured correctly in Google AI Studio Secrets for the backend server process—it simply isn't injected into the separate shell runner.

---

## 3. Frontend / Applet Exposure Check

- `VITE_TEST_POSTGRES_URL`: **ABSENT** from both the dev server and shell environments.
- Static search across `src/`, `vite.config.ts`, and `index.html`: **0 references** to `TEST_POSTGRES_URL`.
- Only reference in the repository: `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`.
- Result: `TEST_POSTGRES_URL` is strictly server-side / backend-only and is **not** exposed to the Vite frontend bundle.

---

## 4. Network & Proxy Posture (No External DB Connection Attempted)

Observed in both environments:
- `HTTP_PROXY`: set (`http` scheme, len 22)
- `HTTPS_PROXY`: set (`http` scheme, len 22)
- `NO_PROXY`: set (len 72)
- `NODE_USE_ENV_PROXY`: `1`

Implications:
- `pg` (node-postgres) connects over raw TCP (typically port `5432` or `6543` for Postgres / Supabase poolers).
- Raw TCP connections do **not** use `HTTP_PROXY`/`HTTPS_PROXY` automatically.
- Direct outbound TCP egress to an external PostgreSQL host was **not tested** during this read-only diagnostic (per instruction not to contact any external database). Egress could still be blocked at the container firewall level even when `TEST_POSTGRES_URL` is present in the process environment.

---

## 5. Additional Safety Observation (Before Running Concurrency Tests)

- `DATABASE_URL` and `SUPABASE_DB_URL` are both **ABSENT** in the dev server process (meaning the preview app itself runs on embedded PGlite, while `SUPABASE_URL` **is** present).
- Because `DATABASE_URL` is absent, the automated check `if (prodUrl && url === prodUrl)` inside `phase2b1-payment-concurrency.pg.test.ts` cannot automatically detect whether `TEST_POSTGRES_URL` accidentally points to the same Supabase project as `SUPABASE_URL`.
- **Recommendation:** During the safety gate prior to running any migration or test, compare the non-secret project/host identifier of `TEST_POSTGRES_URL` against the non-secret project/host identifier of `SUPABASE_URL` (and check existing tables/row counts) **without printing credentials or full URLs**.

---

## 6. Supported Ways to Expose `TEST_POSTGRES_URL` to the Test Runner Securely

**Do NOT:**
- Print `TEST_POSTGRES_URL` or copy it into logs, chat, `.env.example`, committed `.env` files, or source files.
- Prefix it with `VITE_` or expose it via any frontend code or unauthenticated HTTP endpoint.
- Copy secrets out of the running dev server's environment to a shell file or stdout.

**Supported secure options:**

1. **Option A — Dedicated CI / Local Test Runner (Recommended):**
   1. Provision a dedicated disposable PostgreSQL database (separate from production and separate from the app's `SUPABASE_URL` project).
   2. Set `TEST_POSTGRES_URL` as an encrypted CI secret (e.g., GitHub Actions secret) or ephemeral shell variable in your local terminal (never committed to Git).
   3. Confirm direct TCP connectivity on port `5432`/`6543` from that runner.
   4. Run:
      ```bash
      npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts
      ```

2. **Option B — Execute Within the Managed Backend Context (Inside AI Studio, If TCP Egress Allows):**
   - Because Google AI Studio injects `TEST_POSTGRES_URL` into the managed `npm run dev` backend runtime (and **not** into `run_command`), running the safety gate and concurrency suite requires a backend execution path invoked inside that managed server process (for example, a temporary, strictly local-only diagnostic script triggered internally or via `src/server/` **only if explicitly approved**, without exposing any unauthenticated route or leaking the connection string, and removed after verification).
   - **Prerequisite:** First verify whether the AI Studio container allows outbound TCP connections to port `5432`/`6543` (or if it is strictly HTTP-proxy-only). If TCP egress is blocked in AI Studio, **Option A** is the required path.

---

## 7. Next Action (Not Executed Here)

No concurrency tests or external connections were run during this diagnostic. Choose Option A (external/CI runner with a confirmed disposable PostgreSQL database) or approve a strictly isolated Option B safety-gate probe to test disposable identity and TCP reachability inside the managed backend environment without printing any secret values.
