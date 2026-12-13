# End-to-End Completion Plan — 2026-12-05

## Purpose and evidence

This plan replaces broad completeness claims with verified evidence from the
current repository. The application contains 463 TypeScript/TSX implementation
files, 148 server files, 109 applied migration definitions, and 98 backend test
files. The audited build and typecheck pass.

The historical V2 plan records that the earlier high-risk gaps (CSRF,
permission enforcement, 2FA, POS cash reconciliation, Malawi payroll,
communications, BI, QR verification, fixed assets, tax codes, withholding,
production scheduling, and delivery) have implementation and test coverage.
They are therefore not listed as missing modules solely because an older audit
called them out.

## Current verification result

| Check | Result | Interpretation |
| --- | --- | --- |
| `tsc --noEmit` | Pass | Current source is type-safe. |
| `vite build` | Pass | Production client build is valid. |
| Full backend suite | Blocked in this workstation | Every child test process exits before loading tests with Node 24 `uv_os_get_passwd` / `ENOMEM`. This is an execution-host fault, not 98 independent product failures. Re-run under the supported CI runtime before release. |
| Initial JavaScript bundle | Improved in this increment | 3.67 MB / 985 KB gzip → 1.98 MB / 652 KB gzip after deferring feature workspaces. |

## Features judged below a 99% release standard

### P0 — release proof, not a product feature

1. **Reproducible full regression on the supported Node runtime.**
   - The test runner is correctly isolated per test file, but this host cannot
     obtain the current OS user from Node 24.
   - Acceptance: CI on the pinned supported Node release runs all backend,
     frontend, migration, and Playwright suites; failures are triaged as product
     defects rather than masked by environment errors.

2. **Critical-workflow E2E evidence.**
   - Acceptance: authenticated browser flows cover invoice → payment → GL,
     quote → order → production → delivery, POS open → sale/refund → close,
     payroll → payslip/bank file, contract amendment/void, and 2FA recovery.

### P1 — application shell and performance

3. **Complete application-shell code splitting.**
   - This increment moves feature views behind `React.lazy`; the initial bundle
     is materially smaller but still exceeds the 500 KB build warning.
   - Remaining work: lazy-load rarely used global modals and PDF generation,
     split accounting-context-only code from the unauthenticated shell, and set
     a measured JavaScript budget.
   - Acceptance: initial authenticated route is below an agreed gzip budget,
     no ineffective dynamic-import warnings remain, and view/modals open with
     keyboard-accessible loading and error states.

4. **URL routing and deep links.**
   - **Workspace navigation is now addressable** at
     `#/workspace/<view>` and synchronizes with browser Back/Forward, refresh,
     and the existing permission gate.
   - Remaining acceptance: add canonical record-level URLs and server-side
     route handling if shareable non-hash URLs become a product requirement.

5. **Authoritative client state.**
   - The repository still has a large `AccountingContext` alongside direct API
     readers. This creates a risk of stale badges and screen-to-screen drift.
   - Acceptance: define server-query ownership per entity, invalidate after
     mutations, remove demo/working-copy fallbacks for financial data, and add
     regression tests for dashboard/sidebar/screen consistency.

### P1 — AI and document capability boundaries

6. **AI financial grounding coverage.**
   - The AI layer intentionally abstains for tax, VAT, wallet, assessment,
     advances, valuation, payroll, salary, and loan questions. This is safe but
     not feature-complete for an ERP assistant.
   - Acceptance: each added domain uses an authoritative read model,
     permission check, structured citation, claim-verification fixture, and
     abstains on ambiguity.

7. **OCR provider coverage.**
   - OCR fails closed for unsupported provider/model pairs; Anthropic native OCR
     is explicitly not implemented/verified.
   - Acceptance: either document the supported-provider matrix in-product or
     implement and test an Anthropic adapter with file-size, MIME, cost-budget,
     and confidence safeguards.

### P2 — operational depth (requires business policy)

8. **Offline policy enforcement.**
   - The V2 decision is online-only for financial and provider operations. The
     remaining work is consistent UI enforcement and recoverable retry wording.
   - Acceptance: each mutation declares `online-only` or durable-queue support;
     offline browser tests prove unavailable actions cannot silently lose data.

9. **Compliance configuration validation.**
   - Payroll bank formats, tax filing outputs, retention periods, and document
     branding are jurisdiction/provider-specific. They cannot be honestly
     completed without the employer's bank, tax authority, and records-policy
     specifications.
   - Acceptance: versioned configuration plus fixtures supplied and signed off
     by the responsible business owner.

## Execution order

1. Restore a green CI baseline and archive its artifacts.
2. Finish shell splitting and measure startup performance.
3. Introduce URL routing without changing business service contracts.
4. Consolidate client data ownership module by module, beginning with finance.
5. Expand AI/OCR only with provider and policy acceptance criteria.
6. Execute compliance integrations from approved external specifications.

## Definition of done

No module may be called 99% complete without: passing typed build; passing
module, integration, and E2E tests in CI; authorization and idempotency tests
for mutations; accounting reconciliation for financial flows; accessible error
and loading states; performance evidence; and an owner-approved operational
runbook.
