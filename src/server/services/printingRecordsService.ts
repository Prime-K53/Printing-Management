import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, getCompanyAccountingPrefs, postJournalEntry, type ActorContext } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import { writeAuditLog } from '../audit.ts';
import {
  allocateWalletFunds,
  getOrCreateWallet,
  recordWalletDeposit,
  refundWallet,
  releaseWalletAllocation,
} from './customerWalletService.ts';
import {
  allocateCustomerAdvanceToContract,
  assertBranchAllowed,
  releaseContractAdvanceAllocations,
  type AdvanceSourceType,
  type BranchAccessScope,
} from './customerAdvanceService.ts';
import {
  approveJobBudget,
  cancelPrintingJob,
  createDeliveryNote,
  createPrintingJob,
  issueJobMaterials,
  recordMaterialConsumptionAndWaste,
  recordProductionOperation,
  recordQualityInspection,
  reserveJobMaterials,
  returnUnusedMaterials,
} from './productionService.ts';
import { checkRouteIdempotency, divRoundBigInt, formatDecimal6, parseDecimal6, resolveUnifiedNumberingConfig, resolveWorkflowAccounts } from './commercialHelpers.ts';
import { allocateFifoForIssue } from './fifoLotService.ts';
import { formatUnifiedDocumentNumber } from '../../shared/settingsSchema.ts';
import { createInvoiceOrSalesReceipt } from './salesService.ts';
import { readMasterSettingsBundle } from './settingsService.ts';
import { hasPermission } from '../permissions.ts';
import {
  assertTransition,
  isImmutable,
  type PrintingContractStatus,
} from './contractLifecycle.ts';
import { resolveEligibleFinancialAccount } from './bankingService.ts';
import {
  computeCompletionReceiptCanonicalHash,
  formatCompletionReceiptNumber,
} from '../../shared/completionReceiptHash.ts';

/**
 * Server-owned printing production records: prepaid school retainers and
 * examination print batches.
 *
 * Both used to live only in the browser cache. The contract deposit is a real
 * balance-sheet movement (cash in, unearned revenue), so it is posted here.
 */

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/**
 * Atomically claims an idempotency key in the same transaction as the contract
 * mutation. Mirrors the wallet service pattern: insert with status 202/NULL,
 * then finalize the response before COMMIT. A concurrent request blocks on the
 * unique index and either replays the committed body or returns 409.
 */
export async function claimPrintingIdempotency(
  tx: Transaction,
  companyId: number,
  route: string,
  idempotencyKey: string | null | undefined,
  actorUserId: number,
  payload: unknown
): Promise<{ replay?: { status: number; body: any } }> {
  const key = idempotencyKey?.trim().slice(0, 128);
  if (!key) return {};

  const payloadHash = crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');

  for (let attempt = 0; attempt < 2; attempt++) {
    const ins = await tx.query<{ id: number }>(
      `INSERT INTO request_keys (
         company_id, route, idempotency_key, actor_user_id, payload_hash, status_code, response_json
       ) VALUES ($1, $2, $3, $4, $5, 202, NULL)
       ON CONFLICT (company_id, route, idempotency_key) DO NOTHING
       RETURNING id`,
      [companyId, route, key, actorUserId, payloadHash]
    );
    if (ins.rows.length > 0) return {};

    const existing = await tx.query<{
      actor_user_id: number | null;
      payload_hash: string;
      status_code: number;
      response_json: any;
    }>(
      `SELECT actor_user_id, payload_hash, status_code, response_json
         FROM request_keys
        WHERE company_id = $1 AND route = $2 AND idempotency_key = $3
        FOR UPDATE`,
      [companyId, route, key]
    );
    if (existing.rows.length === 0) continue;

    const row = existing.rows[0];
    if (row.actor_user_id != null && Number(row.actor_user_id) !== Number(actorUserId)) {
      throw new AccountingError(409, 'Idempotency key belongs to another user', 'IDEMPOTENCY_ACTOR_CONFLICT');
    }
    if (row.payload_hash !== payloadHash) {
      throw new AccountingError(409, 'Idempotency key reused with a different payload', 'IDEMPOTENCY_CONFLICT');
    }
    if (row.status_code === 202 || row.response_json == null) {
      throw new AccountingError(409, 'A request with this idempotency key is still in progress', 'IDEMPOTENCY_IN_PROGRESS');
    }
    return { replay: { status: row.status_code, body: row.response_json } };
  }

  throw new AccountingError(409, 'Idempotency key could not be claimed', 'IDEMPOTENCY_CONFLICT');
}

export async function completePrintingIdempotency(
  tx: Transaction,
  companyId: number,
  route: string,
  idempotencyKey: string | null | undefined,
  statusCode: number,
  body: unknown
): Promise<void> {
  const key = idempotencyKey?.trim().slice(0, 128);
  if (!key) return;
  await tx.query(
    `UPDATE request_keys
        SET status_code = $3, response_json = $4::jsonb
      WHERE company_id = $1 AND route = $2 AND idempotency_key = $5
        AND status_code = 202`,
    [companyId, route, statusCode, JSON.stringify(body ?? {}), key]
  );
}

function assertIsoDate(value: unknown, field: string): string {
  const raw = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new AccountingError(400, `${field} must be YYYY-MM-DD`, 'INVALID_DATE');
  }
  // Reject impossible calendar dates (e.g. 2026-02-30) that would otherwise
  // surface later as an opaque Postgres cast error (G-16).
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw new AccountingError(400, `${field} is not a valid calendar date`, 'INVALID_DATE');
  }
  return raw;
}

/**
 * Collision-safe company/year document number backed by printing_number_counters (G-13).
 *
 * `next_printing_number()` verifies `app.current_company_id` matches the requested
 * company, so callers that run outside `withCompanyDb` (system transactions in
 * tests and seeds) still allocate the right tenant's counter.
 */
async function nextPrintingNumber(
  tx: Transaction,
  companyId: number,
  scope: 'contract' | 'exam_paper',
  prefix: string,
  minPaddedWidth: number
): Promise<string> {
  const yearRes = await tx.query<{ year: number }>(
    `SELECT EXTRACT(YEAR FROM CURRENT_DATE)::INT AS year`
  );
  const year = Number(yearRes.rows[0]?.year || new Date().getFullYear());
  await tx.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(companyId)]);
  const res = await tx.query<{ number: string }>(
    `SELECT next_printing_number($1, $2, $3, $4, $5) AS number`,
    [companyId, scope, year, prefix, minPaddedWidth]
  );
  const rawNumber = String(res.rows[0]?.number || '').trim();
  if (!rawNumber) {
    throw new AccountingError(500, 'Failed to allocate a printing document number', 'NUMBERING_FAILED');
  }
  const { unifiedDesign, zeroPadding, documentNumbering } = await resolveUnifiedNumberingConfig(tx, companyId);
  if (unifiedDesign) {
    const tailMatch = rawNumber.match(/(\d+)$/);
    const seqNum = tailMatch ? Number(tailMatch[1]) : 1;
    const cleanIdentity =
      prefix.toUpperCase().startsWith('JOB') && documentNumbering.jobPrefix
        ? documentNumbering.jobPrefix
        : prefix.replace(/-+$/g, '');
    return formatUnifiedDocumentNumber(cleanIdentity, unifiedDesign, seqNum, zeroPadding);
  }
  return rawNumber;
}

/**
 * Resolves the unearned-revenue liability account from an explicit code list.
 * There is deliberately no "pick any liability" fallback: posting contract
 * money to an unrelated payroll or long-term liability account would silently
 * corrupt the balance sheet (G-20).
 */
async function resolveLiabilityAccount(tx: Transaction, companyId: number): Promise<number> {
  const byCode = await tx.query<{ id: number }>(
    `SELECT id FROM accounts
      WHERE company_id = $1 AND is_active = TRUE AND code = ANY($2::TEXT[])
      ORDER BY array_position($2::TEXT[], code)
      LIMIT 1`,
    [companyId, ['2250', '2200', '2100', '2300']]
  );
  if (byCode.rows.length > 0) return Number(byCode.rows[0].id);

  throw new AccountingError(
    400,
    'No unearned-revenue liability account is configured for this company',
    'NO_CONTRACT_LIABILITY_ACCOUNT'
  );
}

/**
 * Resolves the earned-revenue income account from an explicit code list. No
 * generic "any income account" fallback (G-20).
 */
async function resolveIncomeAccount(tx: Transaction, companyId: number): Promise<number> {
  const byCode = await tx.query<{ id: number }>(
    `SELECT id FROM accounts
      WHERE company_id = $1 AND is_active = TRUE AND code = ANY($2::TEXT[])
      ORDER BY array_position($2::TEXT[], code)
      LIMIT 1`,
    [companyId, ['4000', '4010', '4900']]
  );
  if (byCode.rows.length > 0) return Number(byCode.rows[0].id);

  throw new AccountingError(
    400,
    'No sales/income account is configured for this company',
    'NO_INCOME_ACCOUNT'
  );
}

export interface ContractAssessmentInput {
  assessmentNumber: number;
  label: string;
  scheduledDate: string;
  agreedAmount: string | number;
  rawPaperItemId?: number | null;
  rawTonerItemId?: number | null;
  learnersCount?: number | null;
  pagesPerLearner?: number | null;
  sheetsPerLearner?: number | null;
  estimatedSheets?: string | number | null;
  estimatedImpressions?: string | number | null;
  paperCost?: string | number | null;
  tonerCost?: string | number | null;
}

export interface CreatePrintingContractInput {
  schoolCustomerId: number;
  branchId?: number | null;
  title: string;
  academicYear: string;
  startDate: string;
  endDate: string;
  totalPrepaidAmount: string | number;
  totalAssessments: number;
  depositBankAccountId: number;
  notes?: string | null;
  expectedCandidates?: number | null;
  assessmentTypeId?: string | null;
  assessmentTypeName?: string | null;
  pricingModel?: string | null;
  chargePerCandidate?: string | number | null;
  printSides?: string | null;
  assessments: ContractAssessmentInput[];
  renewalOfContractId?: number | null;
  idempotencyKey?: string | null;
}

/**
 * Enforces the assessment-allocation invariant against the prepaid total (G-08).
 *
 * - `exact = true`  → SUM(agreed_amount) must equal total_prepaid_amount.
 *   Used at creation and activation, where every kwacha of the retainer must be
 *   assigned to a dated milestone before the contract can be funded.
 * - `exact = false` → SUM(agreed_amount) must not exceed total_prepaid_amount.
 *   Used for later reassessment, where leaving an explicit unallocated residual
 *   is legal (it is surfaced as `unallocated_amount` and settled explicitly).
 */
async function assertAssessmentAllocation(
  tx: Transaction,
  companyId: number,
  contractId: number,
  totalPrepaid: string | bigint,
  options: { exact: boolean }
): Promise<{ allocated: bigint; prepaid: bigint }> {
  const sumRes = await tx.query<{ total: string }>(
    `SELECT COALESCE(SUM(agreed_amount), 0)::text AS total
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2`,
    [companyId, contractId]
  );
  const allocated = parseDecimal4(sumRes.rows[0]?.total || '0');
  const prepaid = typeof totalPrepaid === 'bigint' ? totalPrepaid : parseDecimal4(totalPrepaid);

  if (options.exact) {
    if (allocated !== prepaid) {
      throw new AccountingError(
        400,
        `Assessment allocation (${formatDecimal4(allocated)}) must equal the prepaid amount (${formatDecimal4(prepaid)})`,
        'ASSESSMENT_SUM_MISMATCH'
      );
    }
  } else if (allocated > prepaid) {
    throw new AccountingError(
      400,
      `Assessment allocation (${formatDecimal4(allocated)}) exceeds the prepaid amount (${formatDecimal4(prepaid)})`,
      'ASSESSMENT_SUM_EXCEEDS_PREPAID'
    );
  }

  return { allocated, prepaid };
}

export async function createPrintingContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: CreatePrintingContractInput,
  scope?: BranchAccessScope
) {
  const schoolCustomerId = Number(input.schoolCustomerId);
  if (!Number.isInteger(schoolCustomerId) || schoolCustomerId <= 0) {
    throw new AccountingError(400, 'A school customer is required', 'INVALID_CUSTOMER');
  }
  const title = String(input.title || '').trim();
  if (!title) throw new AccountingError(400, 'Contract title is required', 'TITLE_REQUIRED');

  const startDate = assertIsoDate(input.startDate, 'startDate');
  const endDate = assertIsoDate(input.endDate, 'endDate');
  if (endDate < startDate) {
    throw new AccountingError(400, 'endDate cannot be earlier than startDate', 'INVALID_DATE_RANGE');
  }

  const totalPrepaid = parseDecimal4(input.totalPrepaidAmount);
  if (totalPrepaid <= 0n) {
    throw new AccountingError(400, 'totalPrepaidAmount must be greater than zero', 'INVALID_AMOUNT');
  }

  const totalAssessments = Number(input.totalAssessments);
  if (!Number.isInteger(totalAssessments) || totalAssessments < 2 || totalAssessments > 5) {
    throw new AccountingError(400, 'totalAssessments must be between 2 and 5', 'INVALID_ASSESSMENT_COUNT');
  }

  const resolvedDepositAcct = await resolveEligibleFinancialAccount(
    tx,
    companyId,
    input.depositBankAccountId,
    {
      allowUndeposited: false,
      allowCreditCard: false,
      fieldLabel: 'Contract deposit account',
      errorCode: 'INVALID_BANK_ACCOUNT',
    }
  );
  const depositBankAccountId = resolvedDepositAcct.id;

  const custCheck = await tx.query<{ id: number }>(
    `SELECT id FROM customers WHERE company_id = $1 AND id = $2`,
    [companyId, schoolCustomerId]
  );
  if (custCheck.rows.length === 0) {
    throw new AccountingError(404, 'School customer not found in active company', 'CUSTOMER_NOT_FOUND');
  }

  const branchIdVal =
    input.branchId != null && Number.isInteger(Number(input.branchId)) && Number(input.branchId) > 0
      ? Number(input.branchId)
      : null;
  if (branchIdVal != null) {
    const branchCheck = await tx.query<{ id: number; customer_id: number }>(
      `SELECT id, customer_id FROM customer_branches WHERE company_id = $1 AND id = $2`,
      [companyId, branchIdVal]
    );
    if (branchCheck.rows.length === 0) {
      throw new AccountingError(404, 'Customer branch not found in active company', 'BRANCH_NOT_FOUND');
    }
    if (Number(branchCheck.rows[0].customer_id) !== schoolCustomerId) {
      throw new AccountingError(
        403,
        'Selected branch does not belong to the contract customer',
        'BRANCH_CUSTOMER_MISMATCH'
      );
    }
  }
  assertBranchAllowed(branchIdVal, scope, 'printing contract');

  const assessments = Array.isArray(input.assessments) ? input.assessments : [];
  if (assessments.length !== totalAssessments) {
    throw new AccountingError(
      400,
      `Expected ${totalAssessments} assessment milestone(s) but received ${assessments.length}`,
      'ASSESSMENT_COUNT_MISMATCH'
    );
  }

  // Reject duplicate assessment numbers and out-of-window scheduled dates before
  // any write (G-08, G-16).
  const seenNumbers = new Set<number>();
  for (const a of assessments) {
    const n = Number(a.assessmentNumber);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      throw new AccountingError(400, 'assessmentNumber must be between 1 and 5', 'INVALID_ASSESSMENT_NUMBER');
    }
    if (seenNumbers.has(n)) {
      throw new AccountingError(409, `Assessment #${n} appears more than once`, 'ASSESSMENT_EXISTS');
    }
    seenNumbers.add(n);
    const scheduled = assertIsoDate(a.scheduledDate, 'scheduledDate');
    if (scheduled < startDate || scheduled > endDate) {
      throw new AccountingError(
        400,
        `Assessment #${n} scheduled date ${scheduled} is outside the contract window ${startDate}..${endDate}`,
        'ASSESSMENT_DATE_OUT_OF_RANGE'
      );
    }
  }

  // The liability account must exist up front so the contract is fundable later.
  const liabilityAccountId = await resolveLiabilityAccount(tx, companyId);

  // Exact-sum invariant at creation: every kwacha of the retainer must be
  // assigned to a milestone before the contract can be funded (G-08).
  const projectedSum = assessments.reduce((sum, a) => sum + parseDecimal4(a.agreedAmount ?? 0), 0n);
  if (projectedSum !== totalPrepaid) {
    throw new AccountingError(
      400,
      `Assessment allocation (${formatDecimal4(projectedSum)}) must equal the prepaid amount (${formatDecimal4(totalPrepaid)})`,
      'ASSESSMENT_SUM_MISMATCH'
    );
  }

  const claim = await claimPrintingIdempotency(
    tx,
    companyId,
    'printing_contract_create',
    input.idempotencyKey,
    actor.userId,
    {
      schoolCustomerId,
      title,
      academicYear: String(input.academicYear || '').trim() || `${startDate.slice(0, 4)}`,
      startDate,
      endDate,
      totalPrepaidAmount: formatDecimal4(totalPrepaid),
      totalAssessments,
      depositBankAccountId,
      notes: input.notes ?? null,
      renewalOfContractId: input.renewalOfContractId ?? null,
      assessments: assessments.map(a => ({
        assessmentNumber: Number(a.assessmentNumber),
        label: String(a.label || `Assessment ${a.assessmentNumber}`),
        scheduledDate: a.scheduledDate,
        agreedAmount: formatDecimal4(parseDecimal4(a.agreedAmount ?? 0)),
      })),
    }
  );
  if (claim.replay) {
    return { ...claim.replay.body, idempotentReplay: true } as any;
  }

  // Contracts are always created as drafts. Funding happens later, from the
  // customer wallet, so that every active contract is backed by real cash
  // (D-1 / G-05).
  const contractNumber = await nextPrintingNumber(tx, companyId, 'contract', 'CTR-', 4);

  const expectedCandidatesVal =
    input.expectedCandidates != null && Number.isFinite(Number(input.expectedCandidates))
      ? Math.max(0, Math.trunc(Number(input.expectedCandidates)))
      : null;
  const assessmentTypeIdVal = input.assessmentTypeId ? String(input.assessmentTypeId).trim().slice(0, 80) : null;
  const assessmentTypeNameVal = input.assessmentTypeName ? String(input.assessmentTypeName).trim().slice(0, 160) : null;
  const pricingModelVal = input.pricingModel ? String(input.pricingModel).trim().slice(0, 32) : null;
  const chargePerCandidateVal =
    input.chargePerCandidate != null && Number.isFinite(Number(input.chargePerCandidate))
      ? formatDecimal4(parseDecimal4(input.chargePerCandidate))
      : null;
  const printSidesVal = input.printSides ? String(input.printSides).trim().slice(0, 32) : null;

  const contractIns = await tx.query<{ id: number }>(
    `INSERT INTO printing_contracts (
       company_id, contract_number, school_customer_id, branch_id, title, academic_year,
       start_date, end_date, total_prepaid_amount, total_assessments,
       remaining_balance, completed_assessments, deposit_bank_account_id,
       liability_account_id, deposit_journal_txn_id, status, notes,
       expected_candidates, assessment_type_id, assessment_type_name,
       pricing_model, charge_per_candidate, print_sides,
       renewal_of_contract_id, activated_at, activated_by
     ) VALUES ($1, $2, $3, $20, $4, $5, $6::DATE, $7::DATE, $8::NUMERIC(19,4), $9,
               $8::NUMERIC(19,4), 0, $10, $11, NULL, 'draft', $12,
               $14, $15, $16, $17, $18::NUMERIC(19,4), $19,
               $13, NULL, NULL)
     RETURNING id`,
    [
      companyId,
      contractNumber,
      schoolCustomerId,
      title,
      String(input.academicYear || '').trim() || `${startDate.slice(0, 4)}`,
      startDate,
      endDate,
      formatDecimal4(totalPrepaid),
      totalAssessments,
      depositBankAccountId,
      liabilityAccountId,
      input.notes ?? null,
      input.renewalOfContractId ?? null,
      expectedCandidatesVal,
      assessmentTypeIdVal,
      assessmentTypeNameVal,
      pricingModelVal,
      chargePerCandidateVal,
      printSidesVal,
      input.branchId != null && Number.isInteger(Number(input.branchId)) ? Number(input.branchId) : null,
    ]
  );
  const contractId = Number(contractIns.rows[0].id);

  for (const a of assessments) {
    const paperCost = parseDecimal4(a.paperCost ?? 0);
    const tonerCost = parseDecimal4(a.tonerCost ?? 0);
    const rowLearners =
      a.learnersCount != null && Number.isFinite(Number(a.learnersCount))
        ? Math.max(0, Math.trunc(Number(a.learnersCount)))
        : expectedCandidatesVal;
    const rowPages =
      a.pagesPerLearner != null && Number.isFinite(Number(a.pagesPerLearner)) && Number(a.pagesPerLearner) >= 1
        ? Math.trunc(Number(a.pagesPerLearner))
        : null;
    const rowSheets =
      a.sheetsPerLearner != null && Number.isFinite(Number(a.sheetsPerLearner)) && Number(a.sheetsPerLearner) >= 1
        ? Math.trunc(Number(a.sheetsPerLearner))
        : null;
    await tx.query(
      `INSERT INTO contract_assessment_milestones (
         company_id, contract_id, assessment_number, label, scheduled_date, agreed_amount,
         raw_paper_item_id, raw_toner_item_id, learners_count, pages_per_learner, sheets_per_learner,
         estimated_sheets, estimated_impressions, paper_cost, toner_cost, status
       ) VALUES ($1, $2, $3, $4, $5::DATE, $6::NUMERIC(19,4), $7, $8, $9, $10, $11,
                 $12::NUMERIC(19,6), $13::NUMERIC(19,6), $14::NUMERIC(19,4), $15::NUMERIC(19,4), 'pending')`,
      [
        companyId,
        contractId,
        Number(a.assessmentNumber),
        String(a.label || `Assessment ${a.assessmentNumber}`),
        assertIsoDate(a.scheduledDate, 'scheduledDate'),
        formatDecimal4(parseDecimal4(a.agreedAmount ?? 0)),
        a.rawPaperItemId ? Number(a.rawPaperItemId) : null,
        a.rawTonerItemId ? Number(a.rawTonerItemId) : null,
        rowLearners,
        rowPages,
        rowSheets,
        formatDecimal4(parseDecimal4(a.estimatedSheets ?? 0)),
        formatDecimal4(parseDecimal4(a.estimatedImpressions ?? 0)),
        formatDecimal4(paperCost),
        formatDecimal4(tonerCost),
      ]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_CREATED',
    tableName: 'printing_contracts',
    recordId: contractId,
    newValues: {
      contractNumber,
      title,
      schoolCustomerId,
      totalPrepaidAmount: formatDecimal4(totalPrepaid),
      totalAssessments,
      status: 'draft',
      journalTransactionId: null,
    },
  });

  const result = {
    contractId,
    contractNumber,
    liabilityAccountId,
    fundingSource: 'customer_advance' as const,
    status: 'draft' as const,
    depositJournalTransactionId: null as number | null,
    entryNumber: null as string | null,
    remainingBalance: formatDecimal4(totalPrepaid),
    idempotentReplay: false,
  };

  await completePrintingIdempotency(
    tx,
    companyId,
    'printing_contract_create',
    input.idempotencyKey,
    201,
    result
  );

  return result;
}

/** Returns the wallet allocation backing a contract, if any (G-03, G-27). */
async function findContractAllocation(
  tx: Transaction,
  companyId: number,
  contractId: number
): Promise<{ id: number; amount: string; walletId: number; status: string } | null> {
  const res = await tx.query<{ id: number; amount: string; wallet_id: number; status: string }>(
    `SELECT id, amount::text AS amount, wallet_id, status
       FROM customer_wallet_allocations
      WHERE company_id = $1 AND contract_id = $2 AND allocation_type = 'contract'
      ORDER BY id ASC
      LIMIT 1
      FOR UPDATE`,
    [companyId, contractId]
  );
  if (res.rows.length === 0) return null;
  return {
    id: Number(res.rows[0].id),
    amount: String(res.rows[0].amount),
    walletId: Number(res.rows[0].wallet_id),
    status: String(res.rows[0].status),
  };
}

/**
 * Funds a draft contract from Customer Advances (GL 2320 -> GL 2300) for
 * new contracts, or from the legacy Customer Wallet for historical
 * `legacy_wallet` contracts.
 */
export async function fundContractFromWallet(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: {
    advanceId?: number;
    amount?: string | number;
    sourceDocType?: string | null;
    sourceDocId?: number | null;
    idempotencyKey?: string | null;
    notes?: string | null;
  } = {},
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');
  const fundingSource = row.funding_source || 'customer_advance';

  if (row.status !== 'draft') {
    if (fundingSource !== 'legacy_wallet' && input.idempotencyKey && input.advanceId) {
      const idem = await checkRouteIdempotency<any>(
        tx,
        companyId,
        'customer_advance_allocate_contract',
        input.idempotencyKey,
        {
          advanceId: Number(input.advanceId),
          contractId,
          purpose: 'contract_funding',
          amount: input.amount != null ? formatDecimal4(parseDecimal4(input.amount)) : null,
        }
      );
      if (idem.hit) {
        const alloc = idem.response as any;
        return {
          allocationId: alloc.allocationId,
          amount: alloc.amount,
          remainingContractShortfall: alloc.remainingContractShortfall,
          walletTransactionId: null as number | null,
          journalTransactionId: alloc.journalTransactionId,
          activated: row.status === 'active',
          activationBlocker: null as string | null,
          idempotentReplay: true,
        };
      }
    }
    throw new AccountingError(409, 'Only draft contracts can be funded', 'CONTRACT_NOT_DRAFT');
  }

  if (fundingSource !== 'legacy_wallet') {
    if (!input.advanceId) {
      throw new AccountingError(
        400,
        'An eligible Customer Advance receipt (advanceId) is required to fund a printing contract',
        'ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING'
      );
    }

    const alloc = await allocateCustomerAdvanceToContract(
      tx,
      companyId,
      actor,
      {
        advanceId: Number(input.advanceId),
        contractId,
        amount: input.amount,
        purpose: 'funding',
        sourceDocType: (input.sourceDocType as AdvanceSourceType | null | undefined) ?? null,
        sourceDocId: input.sourceDocId ?? null,
        reason: input.notes ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      },
      scope
    );

    let activated = false;
    let activationBlocker: string | null = null;
    if (parseDecimal4(alloc.remainingContractShortfall) === 0n) {
      const customerSig = await tx.query<{ id: number }>(
        `SELECT id FROM contract_signatures
          WHERE company_id = $1 AND contract_id = $2 AND signer_role = 'customer'
          LIMIT 1`,
        [companyId, contractId]
      );
      if (customerSig.rows.length > 0) {
        try {
          await activatePrintingContract(tx, companyId, actor, contractId, scope);
          activated = true;
        } catch (err: any) {
          activationBlocker = err?.code || 'ACTIVATION_BLOCKED';
        }
      }
    }

    return {
      allocationId: alloc.allocationId,
      amount: alloc.amount,
      remainingContractShortfall: alloc.remainingContractShortfall,
      walletTransactionId: null as number | null,
      journalTransactionId: alloc.journalTransactionId,
      activated,
      activationBlocker,
      idempotentReplay: Boolean(alloc.idempotentReplay),
    };
  }

  const totalPrepaid = parseDecimal4(row.total_prepaid_amount);

  // Legacy wallet path preserved strictly for historical `legacy_wallet` contracts.
  const alreadyAllocatedRes = await tx.query<{ allocated: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS allocated
       FROM customer_wallet_allocations
      WHERE company_id = $1 AND contract_id = $2 AND allocation_type = 'contract'`,
    [companyId, contractId]
  );
  const alreadyAllocated = parseDecimal4(alreadyAllocatedRes.rows[0]?.allocated || '0');
  if (alreadyAllocated >= totalPrepaid) {
    throw new AccountingError(
      409,
      `Contract is already funded for ${formatDecimal4(alreadyAllocated)}. Use a top-up to add funds.`,
      'CONTRACT_ALREADY_FUNDED'
    );
  }
  const remainingToFund = totalPrepaid - alreadyAllocated;

  const wallet = await getOrCreateWallet(tx, companyId, Number(row.school_customer_id));

  const allocation = await allocateWalletFunds(tx, companyId, actor, {
    customerId: Number(row.school_customer_id),
    walletId: wallet.walletId,
    contractId,
    amount: formatDecimal4(remainingToFund),
    idempotencyKey: input.idempotencyKey ?? null,
    allowDraft: true,
    increaseContractTotals: false,
    notes: input.notes ?? 'Contract funding allocation',
  });

  await tx.query(
    `UPDATE printing_contracts
        SET allocated_amount = $3::NUMERIC(19,4)
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, formatDecimal4(totalPrepaid)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_FUNDED',
    tableName: 'printing_contracts',
    recordId: contractId,
    newValues: {
      contractNumber: row.contract_number,
      amount: formatDecimal4(remainingToFund),
      allocationId: allocation.allocationId,
      walletTransactionId: allocation.walletTransaction.id,
      journalTransactionId: allocation.walletTransaction.journalTxnId,
    },
  });

  let activated = false;
  let activationBlocker: string | null = null;
  const customerSig = await tx.query<{ id: number }>(
    `SELECT id FROM contract_signatures
      WHERE company_id = $1 AND contract_id = $2 AND signer_role = 'customer'
      LIMIT 1`,
    [companyId, contractId]
  );
  if (customerSig.rows.length > 0) {
    try {
      await activatePrintingContract(tx, companyId, actor, contractId);
      activated = true;
    } catch (err: any) {
      activationBlocker = err?.code || 'ACTIVATION_BLOCKED';
    }
  }

  return {
    allocationId: allocation.allocationId,
    amount: formatDecimal4(remainingToFund),
    remainingContractShortfall: '0.0000',
    walletTransactionId: allocation.walletTransaction.id,
    journalTransactionId: allocation.walletTransaction.journalTxnId,
    activated,
    activationBlocker,
    idempotentReplay: false,
  };
}

/**
 * Records a pending `contract_activation` approval request (G-03).
 *
 * Nothing else creates these rows, so without this producer activation is
 * unreachable through the API and a draft contract can never be activated.
 */
export async function requestContractActivation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: { reason?: string; amount?: string | number; payload?: unknown } = {}
) {
  const row = await loadContract(tx, companyId, contractId);
  if (row.status !== 'draft') {
    throw new AccountingError(409, 'Only draft contracts can be submitted for activation', 'CONTRACT_NOT_DRAFT');
  }

  // Administrators do not raise internal activation approvals: the customer's
  // acceptance/signature is the approval for contract activation.
  if (actor.role === 'Administrator') {
    throw new AccountingError(
      409,
      'Administrators cannot raise internal activation approvals. Customer acceptance/signature is required for contract activation.',
      'ADMIN_INTERNAL_APPROVAL_FORBIDDEN'
    );
  }

  const reason = String(input.reason || '').trim() || 'Contract activation';
  const payload = input.payload ?? { contractId, reason };
  const payloadHash = crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
  const todayRes = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::TEXT AS today`);

  // One pending activation request per contract: a retry/re-submit returns the
  // existing request instead of queuing a duplicate.
  const existingRes = await tx.query<{ id: number }>(
    `SELECT id FROM approval_requests
      WHERE company_id = $1
        AND action_type = 'contract_activation'
        AND entity_type = 'printing_contract'
        AND entity_id = $2
        AND status = 'pending'
      LIMIT 1`,
    [companyId, contractId]
  );
  if (existingRes.rows.length > 0) {
    return { requestId: Number(existingRes.rows[0].id), status: 'pending' as const };
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO approval_requests (
       company_id, action_type, entity_type, entity_id, amount, requested_by,
       status, payload_json, business_date, payload_hash
     ) VALUES (
       $1, 'contract_activation', 'printing_contract', $2, $3, $4, 'pending',
       $5::jsonb, $6::DATE, $7
     )
     ON CONFLICT (company_id, action_type, entity_type, entity_id)
       WHERE status = 'pending' AND entity_id IS NOT NULL
       DO NOTHING
     RETURNING id`,
    [
      companyId,
      contractId,
      formatDecimal4(parseDecimal4(input.amount ?? row.total_prepaid_amount)),
      actor.userId,
      JSON.stringify(payload),
      todayRes.rows[0].today,
      payloadHash,
    ]
  );

  if (ins.rows.length === 0) {
    // Lost a race with a concurrent request: return the existing pending row.
    const existing = await tx.query<{ id: number }>(
      `SELECT id FROM approval_requests
        WHERE company_id = $1
          AND action_type = 'contract_activation'
          AND entity_type = 'printing_contract'
          AND entity_id = $2
          AND status = 'pending'
        LIMIT 1`,
      [companyId, contractId]
    );
    if (existing.rows.length === 0) {
      throw new AccountingError(409, 'Activation approval is already being processed', 'APPROVAL_DUPLICATE');
    }
    return { requestId: Number(existing.rows[0].id), status: 'pending' as const };
  }

  const requestId = Number(ins.rows[0].id);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_ACTIVATION_REQUESTED',
    tableName: 'approval_requests',
    recordId: requestId,
    newValues: { contractId, contractNumber: row.contract_number, reason },
  });

  return { requestId, status: 'pending' as const };
}

async function resolveForfeitureIncomeAccount(tx: Transaction, companyId: number): Promise<number> {
  const res = await tx.query<{ id: number; code: string | null; name: string }>(
    `SELECT id, code, name
       FROM accounts
      WHERE company_id = $1
        AND is_active = TRUE
        AND (code = '4900' OR detail_type = 'other_income')
      ORDER BY (code = '4900') DESC, id ASC
      LIMIT 1`,
    [companyId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(
      400,
      'No active Other Income account (4900 / other_income) is configured for forfeiture',
      'NO_FORFEITURE_INCOME_ACCOUNT'
    );
  }
  return Number(res.rows[0].id);
}

export async function recordContractAcceptance(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: {
    method: 'drawn' | 'otp' | 'upload';
    signerName: string;
    signerEmail?: string | null;
    signerPhone?: string | null;
    documentVersion: string;
    evidenceFileId?: number | null;
    otpVerified?: boolean;
    outcome?: 'accepted' | 'rejected';
    ipAddress?: string | null;
  }
) {
  const contract = await loadContract(tx, companyId, contractId);
  const signerName = String(input.signerName || '').trim();
  if (!signerName) throw new AccountingError(400, 'Signer name is required', 'SIGNER_REQUIRED');
  const documentVersion = String(input.documentVersion || '').trim();
  if (!documentVersion) {
    throw new AccountingError(400, 'Document version is required', 'DOCUMENT_VERSION_REQUIRED');
  }
  const outcome = input.outcome === 'rejected' ? 'rejected' : 'accepted';
  const otpVerifiedAt =
    input.method === 'otp' && input.otpVerified ? new Date().toISOString() : null;

  const ins = await tx.query<{ id: number; accepted_at: string }>(
    `INSERT INTO contract_acceptances (
       company_id, contract_id, method, signer_name, signer_email, signer_phone,
       document_version, evidence_file_id, otp_verified_at, outcome, ip_address, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id, accepted_at`,
    [
      companyId,
      contractId,
      input.method,
      signerName,
      input.signerEmail?.trim() || null,
      input.signerPhone?.trim() || null,
      documentVersion,
      input.evidenceFileId ?? null,
      otpVerifiedAt,
      outcome,
      input.ipAddress?.trim() || null,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_ACCEPTANCE_RECORDED',
    tableName: 'contract_acceptances',
    recordId: Number(ins.rows[0].id),
    newValues: {
      contractId,
      contractNumber: contract.contract_number,
      method: input.method,
      signerName,
      documentVersion,
      outcome,
      otpVerifiedAt,
    },
  });

  return {
    id: Number(ins.rows[0].id),
    contractId,
    method: input.method,
    outcome,
    acceptedAt: String(ins.rows[0].accepted_at),
  };
}

export async function activatePrintingContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');

  if (row.status === 'active') {
    return getPrintingContract(tx, companyId, contractId);
  }
  if (row.status !== 'draft') {
    throw new AccountingError(409, 'Only draft contracts can be activated', 'CONTRACT_NOT_DRAFT');
  }
  // The lifecycle matrix (contractLifecycle.ts) is the single authority on which
  // roles may perform a transition; the status guard above preserves the precise
  // CONTRACT_NOT_DRAFT error for callers.
  assertTransition(row.status as PrintingContractStatus, 'ACTIVATE', 'active', actor.role);

  // Exact-sum invariant, enforced through the shared helper (G-08).
  await assertAssessmentAllocation(tx, companyId, contractId, row.total_prepaid_amount, {
    exact: true,
  });

  // Customer signature is the approval evidence: a recorded customer
  // signature in the signing ceremony satisfies BOTH the acceptance and the
  // maker-checker approval requirements, so no separate approval request is
  // needed once the customer has signed.
  const customerSignature = await tx.query<{ id: number }>(
    `SELECT id FROM contract_signatures
      WHERE company_id = $1 AND contract_id = $2 AND signer_role = 'customer'
      ORDER BY signed_at DESC
      LIMIT 1`,
    [companyId, contractId]
  );
  const hasCustomerSignature = customerSignature.rows.length > 0;

  const acceptance = await tx.query<{ id: number }>(
    `SELECT id FROM contract_acceptances
      WHERE company_id = $1 AND contract_id = $2 AND outcome = 'accepted'
      ORDER BY accepted_at DESC
      LIMIT 1`,
    [companyId, contractId]
  );
  if (acceptance.rows.length === 0 && !hasCustomerSignature) {
    throw new AccountingError(
      409,
      'Customer acceptance (signature) is required before activation',
      'CUSTOMER_ACCEPTANCE_REQUIRED'
    );
  }

  const approval = await tx.query<{ id: number }>(
    `SELECT id FROM approval_requests
      WHERE company_id = $1
        AND action_type = 'contract_activation'
        AND entity_type = 'printing_contract'
        AND entity_id = $2
        AND status = 'approved'
        AND consumed_at IS NULL
      ORDER BY decided_at DESC
      LIMIT 1
      FOR UPDATE`,
    [companyId, contractId]
  );
  if (approval.rows.length === 0 && !hasCustomerSignature) {
    throw new AccountingError(
      409,
      'An approved contract activation request is required',
      'ACTIVATION_APPROVAL_REQUIRED'
    );
  }

  // Activation only consumes funding that already exists. It never creates the
  // allocation (G-05): check Customer Advances for customer_advance contracts,
  // or customer_wallet_allocations for legacy_wallet contracts.
  let depositJournalTxnId: number | null = row.deposit_journal_txn_id ?? null;
  let activatedAllocatedAmount = formatDecimal4(parseDecimal4(row.total_prepaid_amount));
  let walletAllocationId: number | null = null;
  if ((row.funding_source || 'customer_advance') === 'legacy_wallet') {
    const allocation = await findContractAllocation(tx, companyId, contractId);
    if (!allocation) {
      throw new AccountingError(
        409,
        'Contract is not funded. Allocate retainer funds from the customer wallet before activation.',
        'CONTRACT_NOT_FUNDED'
      );
    }
    walletAllocationId = allocation.id;
    activatedAllocatedAmount = allocation.amount;

    const allocCheck = await tx.query<{ journal_txn_id: number | null }>(
      `SELECT wt.journal_txn_id
         FROM customer_wallet_transactions wt
        WHERE wt.company_id = $1 AND wt.allocation_id = $2
        ORDER BY wt.id ASC
        LIMIT 1`,
      [companyId, allocation.id]
    );
    depositJournalTxnId = allocCheck.rows[0]?.journal_txn_id ?? null;
  } else {
    const advAllocRes = await tx.query<{ net_alloc: string; latest_je_id: number | null }>(
      `SELECT COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE -amount END), 0)::text AS net_alloc,
              MAX(journal_txn_id) AS latest_je_id
         FROM customer_advance_allocations
        WHERE company_id = $1
          AND destination_type = 'printing_contract'
          AND printing_contract_id = $2`,
      [companyId, contractId]
    );
    const netAlloc4 = parseDecimal4(advAllocRes.rows[0]?.net_alloc || '0');
    const totalPrepaid4 = parseDecimal4(row.total_prepaid_amount);
    const remaining4 = parseDecimal4(row.remaining_balance);
    if (netAlloc4 < totalPrepaid4) {
      throw new AccountingError(
        409,
        `Contract is not fully funded (${formatDecimal4(netAlloc4)} of ${formatDecimal4(totalPrepaid4)}). Allocate Customer Advances before activation.`,
        'CONTRACT_NOT_FUNDED'
      );
    }
    if (netAlloc4 > totalPrepaid4) {
      throw new AccountingError(
        409,
        `Contract is overfunded (${formatDecimal4(netAlloc4)} allocated vs ${formatDecimal4(totalPrepaid4)} contract total). Release excess funding before activation.`,
        'CONTRACT_OVERFUNDED'
      );
    }
    if (remaining4 !== totalPrepaid4) {
      throw new AccountingError(
        409,
        `Draft contract remaining balance (${formatDecimal4(remaining4)}) does not match total prepaid amount (${formatDecimal4(totalPrepaid4)}).`,
        'CONTRACT_BALANCE_MISMATCH'
      );
    }
    activatedAllocatedAmount = formatDecimal4(netAlloc4);
    depositJournalTxnId = depositJournalTxnId ?? advAllocRes.rows[0]?.latest_je_id ?? null;
  }

  const acceptanceId =
    acceptance.rows[0] != null
      ? Number(acceptance.rows[0].id)
      : row.customer_acceptance_id != null
        ? Number(row.customer_acceptance_id)
        : null;
  const approvalId = approval.rows[0] != null ? Number(approval.rows[0].id) : null;

  await tx.query(
    `UPDATE printing_contracts
        SET status = 'active',
            activated_at = NOW(),
            activated_by = $3,
            deposit_journal_txn_id = $4,
            allocated_amount = $6::NUMERIC(19,4),
            customer_acceptance_id = $5
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      contractId,
      actor.userId,
      depositJournalTxnId,
      acceptanceId,
      activatedAllocatedAmount,
    ]
  );

  if (approvalId != null) {
    await tx.query(
      `UPDATE approval_requests
        SET consumed_at = NOW()
      WHERE company_id = $1 AND id = $2 AND consumed_at IS NULL`,
      [companyId, approvalId]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_ACTIVATED',
    tableName: 'printing_contracts',
    recordId: contractId,
    oldValues: { status: 'draft' },
    newValues: {
      status: 'active',
      acceptanceId,
      allocationId: walletAllocationId,
      allocatedAmount: activatedAllocatedAmount,
      journalTransactionId: depositJournalTxnId,
      approvalRequestId: approvalId,
      approvalSource: approvalId != null ? 'approval_request' : hasCustomerSignature ? 'customer_signature' : null,
    },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function suspendContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  reason: string
) {
  const row = await loadContract(tx, companyId, contractId, true);
  if (row.status !== 'active') {
    throw new AccountingError(409, 'Only active contracts can be suspended', 'CONTRACT_NOT_ACTIVE');
  }
  assertTransition(row.status as PrintingContractStatus, 'SUSPEND', 'suspended', actor.role);
  const trimmed = String(reason || '').trim();
  if (!trimmed) {
    throw new AccountingError(400, 'A suspension reason is required', 'SUSPENSION_REASON_REQUIRED');
  }

  await tx.query(
    `UPDATE printing_contracts
        SET status = 'suspended',
            suspended_at = NOW(),
            suspended_by = $3,
            suspension_reason = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, actor.userId, trimmed]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_SUSPENDED',
    tableName: 'printing_contracts',
    recordId: contractId,
    oldValues: { status: row.status },
    newValues: { status: 'suspended', reason: trimmed },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function resumeContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number
) {
  const row = await loadContract(tx, companyId, contractId, true);
  if (row.status !== 'suspended') {
    throw new AccountingError(409, 'Only suspended contracts can be resumed', 'CONTRACT_NOT_SUSPENDED');
  }
  assertTransition(row.status as PrintingContractStatus, 'RESUME', 'active', actor.role);

  await tx.query(
    `UPDATE printing_contracts
        SET status = 'active',
            resumed_at = NOW(),
            resumed_by = $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, actor.userId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_RESUMED',
    tableName: 'printing_contracts',
    recordId: contractId,
    oldValues: { status: row.status },
    newValues: { status: 'active' },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function cancelPrintingContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: {
    reason: string;
    settlementMode?: 'refund' | 'forfeit' | null;
    refundBankAccountId?: number | null;
    createRefundRequest?: boolean;
  },
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');
  if (row.status === 'cancelled') {
    throw new AccountingError(409, 'Contract is already cancelled', 'CONTRACT_ALREADY_CANCELLED');
  }
  if (!['active', 'suspended', 'completed'].includes(row.status)) {
    throw new AccountingError(409, 'Contract cannot be cancelled in its current status', 'INVALID_CONTRACT_STATUS');
  }
  assertTransition(row.status as PrintingContractStatus, 'VOID', 'cancelled', actor.role);
  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'A cancellation reason is required', 'CANCELLATION_REASON_REQUIRED');
  }

  const remaining = parseDecimal4(row.remaining_balance);
  let settlementMode: 'refund' | 'forfeit' | null = input.settlementMode ?? null;
  let settledAmount = 0n;
  let releasedToAdvanceAmount = 0n;
  let forfeitedAmount = 0n;
  let settlementJournalId: number | null = null;
  let createdRefundRequests: Array<{ id: number; refundNumber: string; advanceId: number; amount: number }> = [];
  const fundingSource = row.funding_source || 'customer_advance';

  if (remaining > 0n) {
    if (!settlementMode) {
      throw new AccountingError(400, 'Settlement mode is required when a balance remains', 'SETTLEMENT_MODE_REQUIRED');
    }

    if (fundingSource === 'legacy_wallet') {
      const wallet = await getOrCreateWallet(tx, companyId, Number(row.school_customer_id));
      const alloc = await tx.query<{ id: number }>(
        `SELECT id FROM customer_wallet_allocations
          WHERE company_id = $1 AND contract_id = $2 AND allocation_type = 'contract'
          ORDER BY id ASC
          LIMIT 1
          FOR UPDATE`,
        [companyId, contractId]
      );
      if (alloc.rows.length === 0) {
        throw new AccountingError(409, 'Contract allocation not found', 'CONTRACT_ALLOCATION_NOT_FOUND');
      }
      const allocationId = Number(alloc.rows[0].id);

      if (settlementMode === 'refund') {
        if (!input.refundBankAccountId) {
          throw new AccountingError(400, 'Refund bank account is required', 'REFUND_BANK_ACCOUNT_REQUIRED');
        }

        await releaseWalletAllocation(tx, companyId, actor, {
          customerId: Number(row.school_customer_id),
          walletId: wallet.walletId,
          allocationId,
          amount: formatDecimal4(remaining),
          idempotencyKey: `contract-cancel-${contractId}-release`,
          notes: `Release for cancellation: ${reason}`,
        });

        const refund = await refundWallet(tx, companyId, actor, {
          customerId: Number(row.school_customer_id),
          walletId: wallet.walletId,
          amount: formatDecimal4(remaining),
          bankAccountId: Number(input.refundBankAccountId),
          idempotencyKey: `contract-cancel-${contractId}-refund`,
          memo: `Contract cancellation refund: ${reason}`,
        });

        settledAmount = remaining;
        settlementJournalId = refund.walletTransaction.journalTxnId;
      } else {
        const todayRes = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::TEXT AS today`);
        const today = todayRes.rows[0].today;
        const forfeitureIncomeAccountId = await resolveForfeitureIncomeAccount(tx, companyId);

        const posted = await postJournalEntry(tx, companyId, actor, {
          txnDate: today,
          description: `Contract ${row.contract_number} forfeiture — ${reason}`,
          reference: row.contract_number,
          sourceType: 'printing_contract',
          sourceId: contractId,
          idempotencyKey: `contract-forfeit-${contractId}`,
          lines: [
            {
              accountId: Number(row.liability_account_id),
              debit: formatDecimal4(remaining),
              credit: '0.0000',
              description: 'Forfeit unearned contract liability',
            },
            {
              accountId: forfeitureIncomeAccountId,
              debit: '0.0000',
              credit: formatDecimal4(remaining),
              description: 'Contract forfeiture income',
            },
          ],
        });

        await tx.query(
          `UPDATE customer_wallet_allocations
              SET forfeited_amount = forfeited_amount + $3::NUMERIC(19,4),
                  status = CASE
                    WHEN forfeited_amount + $3 + consumed_amount + released_amount >= amount
                    THEN 'cancelled' ELSE status END
            WHERE company_id = $1 AND id = $2`,
          [companyId, allocationId, formatDecimal4(remaining)]
        );

        settledAmount = remaining;
        forfeitedAmount = remaining;
        settlementJournalId = posted.transaction.id;
      }
    } else if (settlementMode === 'refund') {
      const released = await releaseContractAdvanceAllocations(
        tx,
        companyId,
        actor,
        contractId,
        remaining,
        {
          reason,
          createRefundRequest: Boolean(input.createRefundRequest),
          idempotencyPrefix: `contract-cancel-${contractId}`,
        },
        scope
      );
      if (released.releasedTotal4 !== remaining) {
        throw new AccountingError(
          409,
          `Released contract balance (${formatDecimal4(released.releasedTotal4)}) does not match remaining balance (${formatDecimal4(remaining)})`,
          'CONTRACT_RELEASE_MISMATCH'
        );
      }
      settledAmount = released.releasedTotal4;
      releasedToAdvanceAmount = released.releasedTotal4;
      settlementJournalId = released.journalTransactionId;
      createdRefundRequests = released.createdRefundRequests;
    } else {
      const todayRes = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::TEXT AS today`);
      const today = todayRes.rows[0].today;
      const forfeitureIncomeAccountId = await resolveForfeitureIncomeAccount(tx, companyId);

      const posted = await postJournalEntry(tx, companyId, actor, {
        txnDate: today,
        description: `Contract ${row.contract_number} forfeiture — ${reason}`,
        reference: row.contract_number,
        sourceType: 'printing_contract',
        sourceId: contractId,
        idempotencyKey: `contract-forfeit-${contractId}`,
        lines: [
          {
            accountId: Number(row.liability_account_id),
            debit: formatDecimal4(remaining),
            credit: '0.0000',
            description: 'Forfeit unearned contract liability',
          },
          {
            accountId: forfeitureIncomeAccountId,
            debit: '0.0000',
            credit: formatDecimal4(remaining),
            description: 'Contract forfeiture income',
          },
        ],
      });

      settledAmount = remaining;
      forfeitedAmount = remaining;
      settlementJournalId = posted.transaction.id;
    }
  }

  await tx.query(
    `UPDATE printing_contracts
        SET status = 'cancelled',
            cancelled_at = NOW(),
            cancelled_by = $3,
            cancellation_reason = $4,
            settlement_mode = $5,
            settled_amount = $6::NUMERIC(19,4),
            released_to_advance_amount = released_to_advance_amount + $7::NUMERIC(19,4),
            forfeited_amount = forfeited_amount + $8::NUMERIC(19,4),
            settlement_journal_txn_id = $9,
            remaining_balance = 0
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      contractId,
      actor.userId,
      reason,
      settlementMode,
      formatDecimal4(settledAmount),
      formatDecimal4(releasedToAdvanceAmount),
      formatDecimal4(forfeitedAmount),
      settlementJournalId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_CANCELLED',
    tableName: 'printing_contracts',
    recordId: contractId,
    oldValues: { status: row.status, remainingBalance: formatDecimal4(remaining) },
    newValues: {
      status: 'cancelled',
      reason,
      settlementMode,
      settledAmount: formatDecimal4(settledAmount),
      releasedToAdvanceAmount: formatDecimal4(releasedToAdvanceAmount),
      forfeitedAmount: formatDecimal4(forfeitedAmount),
      settlementJournalTxnId: settlementJournalId,
    },
  });

  const hydrated = await getPrintingContract(tx, companyId, contractId);
  return {
    ...hydrated,
    createdRefundRequests,
  };
}

/**
 * Void a contract as a compensating reversal for one raised in error.
 *
 * Distinct from `cancelPrintingContract`:
 *   - cancel settles a remaining balance by refunding to the bank or
 *     forfeiting to income;
 *   - void returns any unallocated retainer to the customer wallet (the exact
 *     inverse of the funding allocation) and posts no income/forfeit.
 *
 * Void is only permitted while nothing has been consumed
 * (`completed_assessments = 0`) and a positive balance remains, is idempotent
 * (a second void is a 409), and is terminal.
 */
export async function voidPrintingContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: { reason: string },
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');
  if (row.status === 'voided') {
    throw new AccountingError(409, 'Contract is already voided', 'CONTRACT_ALREADY_VOIDED');
  }
  if (!['draft', 'active', 'suspended'].includes(row.status)) {
    throw new AccountingError(
      409,
      'Contract cannot be voided in its current status',
      'INVALID_CONTRACT_STATUS'
    );
  }
  assertTransition(row.status as PrintingContractStatus, 'VOID', 'voided', actor.role);

  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'A void reason is required', 'VOID_REASON_REQUIRED');
  }
  if (Number(row.completed_assessments) > 0) {
    throw new AccountingError(
      409,
      'A contract with completed assessments cannot be voided; cancel it instead',
      'CONTRACT_HAS_COMPLETED_ASSESSMENTS'
    );
  }

  const remaining = parseDecimal4(row.remaining_balance);
  if (remaining <= 0n) {
    throw new AccountingError(
      409,
      'There is no remaining retainer to void',
      'NOTHING_TO_VOID'
    );
  }

  let releasedToAdvance4 = 0n;
  if ((row.funding_source || 'customer_advance') === 'legacy_wallet') {
    const wallet = await getOrCreateWallet(tx, companyId, Number(row.school_customer_id));
    const alloc = await tx.query<{ id: number }>(
      `SELECT id FROM customer_wallet_allocations
        WHERE company_id = $1 AND contract_id = $2 AND allocation_type = 'contract'
        ORDER BY id ASC
        LIMIT 1
        FOR UPDATE`,
      [companyId, contractId]
    );
    if (alloc.rows.length === 0) {
      throw new AccountingError(409, 'Contract allocation not found', 'CONTRACT_ALLOCATION_NOT_FOUND');
    }
    const allocationId = Number(alloc.rows[0].id);

    await releaseWalletAllocation(tx, companyId, actor, {
      customerId: Number(row.school_customer_id),
      walletId: wallet.walletId,
      allocationId,
      amount: formatDecimal4(remaining),
      idempotencyKey: `contract-void-${contractId}-release`,
      notes: `Void reversal: ${reason}`,
    });
  } else {
    const released = await releaseContractAdvanceAllocations(
      tx,
      companyId,
      actor,
      contractId,
      remaining,
      {
        reason: `Void reversal: ${reason}`,
        createRefundRequest: false,
        idempotencyPrefix: `contract-void-${contractId}`,
      },
      scope
    );
    if (released.releasedTotal4 !== remaining) {
      throw new AccountingError(
        409,
        `Released contract balance (${formatDecimal4(released.releasedTotal4)}) does not match remaining balance (${formatDecimal4(remaining)})`,
        'CONTRACT_RELEASE_MISMATCH'
      );
    }
    releasedToAdvance4 = released.releasedTotal4;
  }

  await tx.query(
    `UPDATE printing_contracts
        SET status = 'voided',
            voided_at = NOW(),
            voided_by = $3,
            void_reason = $4,
            released_to_advance_amount = released_to_advance_amount + $5::NUMERIC(19,4),
            remaining_balance = 0,
            credit_balance = FALSE
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, actor.userId, reason, formatDecimal4(releasedToAdvance4)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_VOIDED',
    tableName: 'printing_contracts',
    recordId: contractId,
    oldValues: { status: row.status, remainingBalance: formatDecimal4(remaining) },
    newValues: {
      status: 'voided',
      reason,
      releasedToAdvanceAmount: formatDecimal4(releasedToAdvance4),
    },
  });

  return getPrintingContract(tx, companyId, contractId);
}

/**
 * Read-only reconciliation report for printing contracts, grouped by customer.
 *
 * Surfaces commercial value, funding position, document gaps and suspected
 * discrepancies without mutating anything.
 */
export async function getContractReconciliation(
  tx: Transaction,
  companyId: number,
  scope?: BranchAccessScope
) {
  if (Array.isArray(scope?.allowedBranchIds)) {
    throw new AccountingError(
      403,
      'Branch-restricted users cannot view company-wide contract reconciliation',
      'BRANCH_RESTRICTED_SCOPE'
    );
  }
  const res = await tx.query<{
    school_customer_id: string;
    contract_count: string;
    total_value: string;
    consumed: string;
    reserved: string;
    total_assessments: string;
    completed_assessments: string;
    missing_docs: string;
    discrepancies: string;
  }>(
    `SELECT
        school_customer_id::text AS school_customer_id,
        COUNT(*)::text AS contract_count,
        COALESCE(SUM(total_prepaid_amount), 0)::text AS total_value,
        COALESCE(SUM(total_prepaid_amount - remaining_balance), 0)::text AS consumed,
        COALESCE(SUM(remaining_balance), 0)::text AS reserved,
        COALESCE(SUM(total_assessments), 0)::text AS total_assessments,
        COALESCE(SUM(completed_assessments), 0)::text AS completed_assessments,
        COUNT(*) FILTER (WHERE status = 'active' AND deposit_invoice_id IS NULL)::text AS missing_docs,
        COUNT(*) FILTER (WHERE credit_balance = TRUE OR (status = 'completed' AND remaining_balance > 0))::text AS discrepancies
      FROM printing_contracts
     WHERE company_id = $1
     GROUP BY school_customer_id
     ORDER BY school_customer_id ASC`,
    [companyId]
  );

  const customers = res.rows.map(r => ({
    customerId: Number(r.school_customer_id),
    contractCount: Number(r.contract_count),
    totalValue: Number(r.total_value),
    consumed: Number(r.consumed),
    reserved: Number(r.reserved),
    totalAssessments: Number(r.total_assessments),
    completedAssessments: Number(r.completed_assessments),
    missingDocuments: Number(r.missing_docs),
    discrepancies: Number(r.discrepancies),
  }));

  const totals = customers.reduce(
    (acc, c) => ({
      customers: acc.customers + 1,
      contracts: acc.contracts + c.contractCount,
      discrepancies: acc.discrepancies + c.discrepancies,
      missingDocuments: acc.missingDocuments + c.missingDocuments,
      totalValue: acc.totalValue + c.totalValue,
    }),
    { customers: 0, contracts: 0, discrepancies: 0, missingDocuments: 0, totalValue: 0 }
  );

  const fundingRes = await tx.query<{
    adv_contracts: string;
    legacy_contracts: string;
    total_topup: string;
    total_released: string;
    total_forfeited: string;
    expected_contract_liability: string;
  }>(
    `SELECT COUNT(*) FILTER (WHERE COALESCE(funding_source, 'customer_advance') = 'customer_advance')::text AS adv_contracts,
            COUNT(*) FILTER (WHERE funding_source = 'legacy_wallet')::text AS legacy_contracts,
            COALESCE(SUM(COALESCE(topup_amount, 0)), 0)::NUMERIC(19,4)::text AS total_topup,
            COALESCE(SUM(COALESCE(released_to_advance_amount, 0)), 0)::NUMERIC(19,4)::text AS total_released,
            COALESCE(SUM(COALESCE(forfeited_amount, 0)), 0)::NUMERIC(19,4)::text AS total_forfeited,
            COALESCE(SUM(
              CASE
                WHEN status IN ('active', 'suspended', 'completed') THEN remaining_balance
                WHEN status = 'draft' AND deposit_journal_txn_id IS NOT NULL THEN COALESCE(allocated_amount, 0)
                ELSE 0
              END
            ), 0)::NUMERIC(19,4)::text AS expected_contract_liability
       FROM printing_contracts
      WHERE company_id = $1`,
    [companyId]
  );

  const netAdvAllocRes = await tx.query<{ net_alloc: string }>(
    `SELECT COALESCE(SUM(CASE WHEN entry_type = 'allocation' THEN amount ELSE -amount END), 0)::NUMERIC(19,4)::text AS net_alloc
       FROM customer_advance_allocations
      WHERE company_id = $1 AND destination_type = 'printing_contract'`,
    [companyId]
  );

  const gl2300Res = await tx.query<{ gl_balance: string }>(
    `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS gl_balance
       FROM journal_lines jl
       JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts ac ON ac.company_id = jl.company_id AND ac.id = jl.account_id
      WHERE jl.company_id = $1
        AND ac.code = '2300'
        AND jt.is_posted = TRUE`,
    [companyId]
  );

  const fRow = fundingRes.rows[0];
  const expectedLiability4 = parseDecimal4(fRow?.expected_contract_liability || '0');
  const gl2300Balance4 = parseDecimal4(gl2300Res.rows[0]?.gl_balance || '0');
  const gl2300Variance4 = gl2300Balance4 - expectedLiability4;
  const netAdvAlloc4 = parseDecimal4(netAdvAllocRes.rows[0]?.net_alloc || '0');

  return {
    customers,
    totals,
    fundingSummary: {
      customerAdvanceContracts: Number(fRow?.adv_contracts || 0),
      legacyWalletContracts: Number(fRow?.legacy_contracts || 0),
      totalTopUp: toMoneyNumber(parseDecimal4(fRow?.total_topup || '0')),
      totalReleasedToAdvance: toMoneyNumber(parseDecimal4(fRow?.total_released || '0')),
      totalForfeited: toMoneyNumber(parseDecimal4(fRow?.total_forfeited || '0')),
      netAdvanceAllocations: toMoneyNumber(netAdvAlloc4),
      expectedContractLiability: toMoneyNumber(expectedLiability4),
      gl2300Balance: toMoneyNumber(gl2300Balance4),
      gl2300Variance: toMoneyNumber(gl2300Variance4),
      isReconciled: totals.discrepancies === 0 && gl2300Variance4 === 0n,
    },
  };
}

/**
 * List the append-only signature ceremony records for a contract.
 */
export async function listContractSignatures(
  tx: Transaction,
  companyId: number,
  contractId: number
) {
  const res = await tx.query(
    `SELECT id, signer_role, signer_name, method, document_version, signed_at
       FROM contract_signatures
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY signed_at ASC, id ASC`,
    [companyId, contractId]
  );
  return res.rows;
}

/**
 * Record a signature in the contract signing ceremony.
 *
 * The company must sign before the customer, each role signs at most once, and
 * records are append-only (never updated or deleted).
 */
export async function recordContractSignature(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: {
    signerRole: 'company' | 'customer';
    signerName?: string | null;
    method?: 'drawn' | 'typed' | 'upload' | 'settings';
    signatureData?: string | null;
    documentVersion?: string | null;
    useSettingsSignature?: boolean;
  }
) {
  const contract = await loadContract(tx, companyId, contractId);
  if (input.signerRole !== 'company' && input.signerRole !== 'customer') {
    throw new AccountingError(400, 'Invalid signer role', 'INVALID_SIGNER_ROLE');
  }

  let signerName = String(input.signerName || '').trim();
  let signatureData = String(input.signatureData || '').trim();
  let method: 'drawn' | 'typed' | 'upload' =
    input.method === 'drawn' || input.method === 'upload' ? input.method : 'typed';

  if (input.signerRole === 'company') {
    const wantsSettingsSignature =
      input.useSettingsSignature === true ||
      input.method === 'settings' ||
      !signatureData;
    if (wantsSettingsSignature) {
      const sigSettingRes = await tx.query<{ setting_value: string }>(
        `SELECT setting_value FROM company_settings
          WHERE company_id = $1 AND setting_key = 'branding.signature_base64'
          LIMIT 1`,
        [companyId]
      );
      const settingsSig = String(sigSettingRes.rows[0]?.setting_value || '').trim();
      if (settingsSig) {
        signatureData = settingsSig;
        method = 'upload';
      }
    }
    if (!signerName) {
      const userRes = await tx.query<{ display_name: string }>(
        `SELECT display_name FROM users WHERE id = $1 LIMIT 1`,
        [actor.userId]
      );
      signerName = String(userRes.rows[0]?.display_name || actor.username || '').trim();
    }
  }

  if (!signerName) throw new AccountingError(400, 'Signer name is required', 'SIGNER_REQUIRED');
  if (!signatureData) {
    throw new AccountingError(400, 'Signature data is required', 'SIGNATURE_DATA_REQUIRED');
  }

  const existing = await tx.query<{ signer_role: string }>(
    `SELECT signer_role FROM contract_signatures
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY signed_at ASC, id ASC`,
    [companyId, contractId]
  );
  const roles = existing.rows.map(r => r.signer_role);
  if (roles.includes(input.signerRole)) {
    throw new AccountingError(
      409,
      `The ${input.signerRole} has already signed`,
      'ALREADY_SIGNED'
    );
  }
  if (input.signerRole === 'customer' && !roles.includes('company')) {
    throw new AccountingError(
      409,
      'The company must sign before the customer',
      'COMPANY_SIGNATURE_REQUIRED'
    );
  }

  const ins = await tx.query<{ id: number; signed_at: string }>(
    `INSERT INTO contract_signatures (
       company_id, contract_id, signer_role, signer_name, method, signature_data,
       document_version, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, signed_at`,
    [
      companyId,
      contractId,
      input.signerRole,
      signerName,
      method,
      signatureData,
      input.documentVersion?.trim() || null,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_SIGNED',
    tableName: 'contract_signatures',
    recordId: Number(ins.rows[0].id),
    newValues: {
      contractId,
      contractNumber: contract.contract_number,
      signerRole: input.signerRole,
      signerName,
      method,
    },
  });

  // The customer's signature IS the approval: no maker-checker request is
  // raised. When the contract is already funded it activates immediately in
  // this transaction; funding or role blockers are reported (not thrown) so
  // the signature record itself always succeeds.
  let autoApproved = false;
  let activated = false;
  let activationBlocker: string | null = null;
  if (input.signerRole === 'customer') {
    autoApproved = true;
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'PRINTING_CONTRACT_APPROVED_BY_SIGNATURE',
      tableName: 'contract_signatures',
      recordId: Number(ins.rows[0].id),
      newValues: {
        contractId,
        contractNumber: contract.contract_number,
        signerName,
        method,
      },
    });
    if (contract.status === 'draft') {
      try {
        await activatePrintingContract(tx, companyId, actor, contractId);
        activated = true;
      } catch (err: any) {
        activationBlocker = err?.code || 'ACTIVATION_BLOCKED';
      }
    }
  }

  return {
    id: Number(ins.rows[0].id),
    signedAt: String(ins.rows[0].signed_at),
    autoApproved,
    activated,
    activationBlocker,
  };
}

export interface ExamPaperInput {
  subjectName: string;
  pages: number;
  sheetsPerLearner?: number | null;
  copies: number;
  teacherCopies?: number;
  plannedProductionQuantity?: number;
  billableQuantity?: number;
  rawPaperItemId: number;
  rawTonerItemId: number;
  printSide?: string;
  bindingType?: string;
  paperSize?: string;
  printingItemId?: number | null;
  machineId?: number | null;
  makeReadySheets?: string | number | null;
  runningWastePct?: string | number | null;
  // Accepted for legacy callers but deliberately ignored: the server computes
  // sheets, impressions and costs from trusted inventory/specification records.
  sheetsUsed?: string | number | null;
  impressionsUsed?: string | number | null;
  paperCost?: string | number | null;
  tonerCost?: string | number | null;
  productionDate?: string | null;
  notes?: string | null;
}

export interface ExamClassInput {
  className: string;
  learnersCount: number;
  pricePerLearner: string | number;
  contractId?: number | null;
  assessmentNumber?: number | null;
  papers: ExamPaperInput[];
}

export interface CreateExamBatchInput {
  schoolCustomerId: number;
  assessmentName: string;
  className?: string;
  learnersCount?: number;
  pricePerLearner?: string | number;
  contractId?: number | null;
  assessmentNumber?: number | null;
  papers?: ExamPaperInput[];
  classes?: ExamClassInput[];
  dueDate?: string | null;
  priority?: string | null;
  idempotencyKey?: string | null;
}

type ExamBatchRow = {
  id: number;
  school_customer_id: number;
  assessment_name: string;
  class_name: string;
  learners_count: number;
  price_per_learner: string;
  contract_id: number | null;
  assessment_number: number | null;
};

function normalizeExamClasses(input: CreateExamBatchInput): ExamClassInput[] {
  const supplied = Array.isArray(input.classes) ? input.classes : [];
  if (supplied.length > 0) return supplied;
  if (!String(input.className || '').trim()) {
    throw new AccountingError(400, 'className is required', 'MISSING_BATCH_FIELDS');
  }
  return [
    {
      className: String(input.className),
      learnersCount: Number(input.learnersCount),
      pricePerLearner: input.pricePerLearner ?? 0,
      contractId: input.contractId ?? null,
      assessmentNumber: input.assessmentNumber ?? null,
      papers: Array.isArray(input.papers) ? input.papers : [],
    },
  ];
}

async function assertExamContract(
  tx: Transaction,
  companyId: number,
  schoolCustomerId: number,
  contractId: number | null,
  assessmentNumber: number | null
): Promise<void> {
  if (contractId == null) return;
  const contract = await tx.query<{
    id: number;
    school_customer_id: number;
    total_assessments: number;
    status: string;
  }>(
    `SELECT id, school_customer_id, total_assessments, status
       FROM printing_contracts
      WHERE company_id = $1 AND id = $2
      FOR SHARE`,
    [companyId, contractId]
  );
  if (contract.rows.length === 0) {
    throw new AccountingError(404, 'Contract not found', 'CONTRACT_NOT_FOUND');
  }
  const c = contract.rows[0];
  if (Number(c.school_customer_id) !== schoolCustomerId) {
    throw new AccountingError(400, 'The contract belongs to a different school', 'CONTRACT_SCHOOL_MISMATCH');
  }
  if (assessmentNumber == null || assessmentNumber < 1 || assessmentNumber > Number(c.total_assessments)) {
    throw new AccountingError(
      400,
      `assessmentNumber must be between 1 and ${c.total_assessments} for this contract`,
      'ASSESSMENT_OUT_OF_RANGE'
    );
  }
  const ms = await tx.query<{ status: string }>(
    `SELECT status FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3
      FOR SHARE`,
    [companyId, contractId, assessmentNumber]
  );
  if (ms.rows.length === 0) {
    throw new AccountingError(404, 'Assessment not found on this contract', 'ASSESSMENT_NOT_FOUND');
  }
  if (ms.rows[0].status !== 'pending') {
    throw new AccountingError(409, 'The referenced assessment is no longer pending', 'ASSESSMENT_NOT_PENDING');
  }
  if (c.status !== 'active') {
    throw new AccountingError(409, 'The contract is not active', 'CONTRACT_NOT_ACTIVE');
  }
}

type ExamPaperEventInput = {
  companyId: number;
  batchId: number;
  paperId: number;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  actorUserId: number | null;
  reason?: string | null;
  quantityDelta?: string | number | null;
  inventoryTxnId?: number | null;
  journalTxnId?: number | null;
  invoiceId?: number | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
};

async function insertExamPaperEvent(tx: Transaction, event: ExamPaperEventInput): Promise<void> {
  await tx.query(
    `INSERT INTO exam_paper_events (
       company_id, batch_id, paper_id, event_type, from_status, to_status,
       actor_user_id, reason, quantity_delta, inventory_txn_id, journal_txn_id,
       invoice_id, idempotency_key, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::NUMERIC(19,6), $10, $11, $12, $13, $14::jsonb)`,
    [
      event.companyId,
      event.batchId,
      event.paperId,
      event.eventType,
      event.fromStatus,
      event.toStatus,
      event.actorUserId,
      event.reason ?? null,
      event.quantityDelta != null ? String(event.quantityDelta) : null,
      event.inventoryTxnId ?? null,
      event.journalTxnId ?? null,
      event.invoiceId ?? null,
      event.idempotencyKey ?? null,
      JSON.stringify(event.metadata ?? {}),
    ]
  );
}

async function createExamProductionJob(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  params: {
    schoolCustomerId: number;
    customerName: string;
    assessmentName: string;
    className: string;
    paper: ExamPaperInput;
    subjectName: string;
    pages: number;
    copies: number;
    teacherCopies?: number;
    printSide: 'Single-Sided' | 'Duplex';
    productionDate: string;
    idempotencyKey: string | null;
  }
) {
  const p = params.paper;
  // D3: the press run produces learner + teacher copies. ordered_qty reflects
  // the full production quantity so produced_qty never exceeds it.
  const teacherCopies = params.teacherCopies != null ? Number(params.teacherCopies) : 0;
  const orderedQty = Number(params.copies) + teacherCopies;
  const job = await createPrintingJob(tx, companyId, actor, {
    jobType: 'exam_paper',
    customerId: params.schoolCustomerId,
    customerName: params.customerName,
    rawPaperItemId: Number(p.rawPaperItemId),
    rawTonerItemId: Number(p.rawTonerItemId),
    machineId: p.machineId ? Number(p.machineId) : null,
    title: `${params.assessmentName} — ${params.className} — ${params.subjectName}`,
    pages: params.pages,
    sheetsPerCopy: p.sheetsPerLearner != null ? Number(p.sheetsPerLearner) : undefined,
    copies: orderedQty,
    orderedQty,
    printSide: params.printSide,
    makeReadySheets: p.makeReadySheets != null ? Number(p.makeReadySheets) : 0,
    runningWastePct: p.runningWastePct != null ? Number(p.runningWastePct) : 0,
    jobDate: params.productionDate,
    manualSellingPrice: 0,
    notes: p.notes ?? null,
    idempotencyKey: params.idempotencyKey
      ? `${params.idempotencyKey}:exam-job:${params.className}:${params.subjectName}`
      : null,
  });
  return job.job;
}

export async function createExamBatch(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: CreateExamBatchInput
) {
  const route = 'exam_batch_create';
  const claim = await claimPrintingIdempotency(
    tx,
    companyId,
    route,
    input.idempotencyKey,
    actor.userId,
    input
  );
  if (claim.replay) return claim.replay.body.batch;

  const schoolCustomerId = Number(input.schoolCustomerId);
  if (!Number.isInteger(schoolCustomerId) || schoolCustomerId <= 0) {
    throw new AccountingError(400, 'A school customer is required', 'INVALID_CUSTOMER');
  }
  const assessmentName = String(input.assessmentName || '').trim();
  if (!assessmentName) {
    throw new AccountingError(400, 'assessmentName is required', 'MISSING_BATCH_FIELDS');
  }

  const custCheck = await tx.query<{ id: number; company_name: string }>(
    `SELECT id, company_name FROM customers WHERE company_id = $1 AND id = $2`,
    [companyId, schoolCustomerId]
  );
  if (custCheck.rows.length === 0) {
    throw new AccountingError(404, 'School customer not found in active company', 'CUSTOMER_NOT_FOUND');
  }
  const customerName = custCheck.rows[0].company_name;

  const classes = normalizeExamClasses(input);
  const seenClasses = new Set<string>();
  for (const cls of classes) {
    const key = String(cls.className || '').trim().toLowerCase();
    if (!key) throw new AccountingError(400, 'className is required for every class', 'MISSING_BATCH_FIELDS');
    if (seenClasses.has(key)) {
      throw new AccountingError(400, `Duplicate class '${cls.className}' in the same examination submission`, 'DUPLICATE_CLASS');
    }
    seenClasses.add(key);
    if (!Number.isInteger(Number(cls.learnersCount)) || Number(cls.learnersCount) <= 0) {
      throw new AccountingError(400, 'learnersCount must be a positive integer for every class', 'INVALID_LEARNER_COUNT');
    }
    if (!Array.isArray(cls.papers) || cls.papers.length === 0) {
      throw new AccountingError(400, `At least one paper is required for ${cls.className}`, 'NO_PAPERS');
    }
  }

  const priority = ['low', 'normal', 'high', 'urgent'].includes(String(input.priority))
    ? String(input.priority)
    : 'normal';

  // Decision 1 / Correction 2: establish the immutable parent group identity
  // once, at initial batch creation. The reference is persisted and reused by
  // every subsequent checkpoint; retries never re-derive it from the payload.
  const groupReference = crypto.randomUUID();
  const groupIns = await tx.query<{ id: number }>(
    `INSERT INTO exam_batch_groups (
       company_id, school_customer_id, assessment_name, group_reference, status, created_by
     ) VALUES ($1, $2, $3, $4, 'draft', $5)
     RETURNING id`,
    [companyId, schoolCustomerId, assessmentName, groupReference, actor.userId]
  );
  const examBatchGroupId = Number(groupIns.rows[0].id);
  const today = new Date().toISOString().slice(0, 10);
  const dueDate = input.dueDate ? assertIsoDate(input.dueDate, 'dueDate') : null;
  if (dueDate && dueDate < today) {
    throw new AccountingError(400, 'dueDate cannot be before today', 'INVALID_DUE_DATE');
  }

  const createdBatches: Array<{
    batchId: number;
    className: string;
    learnersCount: number;
    pricePerLearner: number;
    classRevenue: number;
    dueDate: string | null;
    priority: string;
  }> = [];
  const createdPapers: any[] = [];
  const { settings: masterSettings } = await readMasterSettingsBundle(tx, companyId);
  const configuredTeacherCopies = Math.max(0, Math.trunc(Number(masterSettings.production.defaultExamTeacherCopies ?? 2)));

  for (const cls of classes) {
    const className = String(cls.className).trim();
    const learnersCount = Number(cls.learnersCount);
    const pricePerLearner = Number(cls.pricePerLearner ?? 0);
    if (!Number.isFinite(pricePerLearner) || pricePerLearner < 0) {
      throw new AccountingError(400, 'pricePerLearner must be a non-negative number', 'INVALID_PRICE');
    }
    const contractId = cls.contractId ? Number(cls.contractId) : null;
    const assessmentNumber = cls.assessmentNumber ? Number(cls.assessmentNumber) : null;
    await assertExamContract(tx, companyId, schoolCustomerId, contractId, assessmentNumber);

    const batchIns = await tx.query<{ id: number }>(
      `INSERT INTO exam_assessment_batches (
         company_id, school_customer_id, assessment_name, class_name, learners_count,
         price_per_learner, contract_id, assessment_number, status, due_date, priority
       ) VALUES ($1, $2, $3, $4, $5, $6::NUMERIC(19,4), $7, $8, 'scheduled', $9::DATE, $10)
       RETURNING id`,
      [
        companyId,
        schoolCustomerId,
        assessmentName,
        className,
        learnersCount,
        formatDecimal4(parseDecimal4(pricePerLearner)),
        contractId,
        assessmentNumber,
        dueDate,
        priority,
      ]
    );
    const batchId = Number(batchIns.rows[0].id);
    await tx.query(
      `UPDATE exam_assessment_batches SET exam_batch_group_id = $3
        WHERE company_id = $1 AND id = $2`,
      [companyId, batchId, examBatchGroupId]
    );
    createdBatches.push({
      batchId,
      className,
      learnersCount,
      pricePerLearner,
      classRevenue: Math.round(learnersCount * pricePerLearner * 10000) / 10000,
      dueDate,
      priority,
    });

    for (const p of cls.papers) {
      const subjectName = String(p.subjectName || '').trim();
      if (!subjectName) {
        throw new AccountingError(400, 'subjectName is required for every examination paper', 'MISSING_SUBJECT');
      }
      const pages = Number(p.pages);
      const copies = Number(p.copies);
      if (!Number.isInteger(pages) || pages <= 0 || !Number.isInteger(copies) || copies <= 0) {
        throw new AccountingError(400, 'pages and copies must be positive integers', 'INVALID_PAPER_QUANTITY');
      }
      if (p.sheetsPerLearner != null) {
        const spl = Number(p.sheetsPerLearner);
        if (!Number.isInteger(spl) || spl <= 0) {
          throw new AccountingError(400, 'sheetsPerLearner must be a positive integer', 'INVALID_PAPER_QUANTITY');
        }
      }
      if (copies < learnersCount) {
        throw new AccountingError(
          400,
          `copies (${copies}) cannot be below the ${learnersCount} learners in ${className}`,
          'COPIES_BELOW_LEARNERS'
        );
      }
      const rawPaperItemId = Number(p.rawPaperItemId);
      const rawTonerItemId = Number(p.rawTonerItemId);
      if (!Number.isInteger(rawPaperItemId) || !Number.isInteger(rawTonerItemId)) {
        throw new AccountingError(400, 'rawPaperItemId and rawTonerItemId are required', 'INVALID_MATERIAL');
      }
      if (rawPaperItemId === rawTonerItemId) {
        throw new AccountingError(400, 'Paper and toner must reference different inventory items', 'INVALID_MATERIAL');
      }
      const matRes = await tx.query<{ id: number; item_type: string; is_active: boolean; paper_spec_id: number | null }>(
        `SELECT id, item_type, is_active, paper_spec_id
           FROM inventory_items
          WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
        [companyId, [rawPaperItemId, rawTonerItemId]]
      );
      if (matRes.rows.length !== 2 || matRes.rows.some(r => r.item_type !== 'raw_material' || !r.is_active)) {
        throw new AccountingError(400, 'Paper and toner must be active raw_material items in this company', 'INVALID_MATERIAL');
      }
      const paperItem = matRes.rows.find(r => Number(r.id) === rawPaperItemId)!;

      let printingItemId: number | null = p.printingItemId ? Number(p.printingItemId) : null;
      if (printingItemId != null) {
        const svc = await tx.query<{ item_type: string; is_active: boolean }>(
          `SELECT item_type, is_active FROM inventory_items WHERE company_id = $1 AND id = $2`,
          [companyId, printingItemId]
        );
        if (svc.rows.length === 0 || svc.rows[0].item_type !== 'printing_service' || !svc.rows[0].is_active) {
          throw new AccountingError(400, 'printingItemId must be an active printing_service item', 'INVALID_PRINTING_ITEM');
        }
      }

      const paperSize = ['A4', 'A3', 'B5', 'Letter'].includes(String(p.paperSize))
        ? String(p.paperSize)
        : 'A4';
      const printSide: 'Single-Sided' | 'Duplex' = p.printSide === 'Single-Sided' ? 'Single-Sided' : 'Duplex';
      const bindingType = ['Stapled', 'Saddle-Stitched', 'Loose Leaf', 'Booklet'].includes(String(p.bindingType))
        ? String(p.bindingType)
        : 'Stapled';
      const productionDate = assertIsoDate(p.productionDate, today);
      const jobNumber = await nextPrintingNumber(tx, companyId, 'exam_paper', 'EXM-', 4);

      const teacherCopies = configuredTeacherCopies;
      const plannedQty = p.plannedProductionQuantity ?? (copies + teacherCopies);
      const billableQty = p.billableQuantity ?? copies;

      const ins = await tx.query<{ id: number }>(
        `INSERT INTO exam_papers (
           company_id, batch_id, job_number, subject_name, pages, sheets_per_learner, copies,
           teacher_copies, planned_production_quantity, billable_quantity,
           raw_paper_item_id, raw_toner_item_id, paper_spec_id, print_side, binding_type,
           sheets_used, impressions_used, paper_cost, toner_cost, status, production_date,
           notes, paper_size, printing_item_id, machine_id, created_by, queued_at,
           cost_status, cost_warnings
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                   0, 0, 0, 0, 'queued', $16::DATE, $17, $18, $19, $20, $21, NOW(),
                   'estimated', '[]'::jsonb)
         RETURNING id`,
        [
          companyId,
          batchId,
          jobNumber,
          subjectName,
          pages,
          p.sheetsPerLearner != null ? Number(p.sheetsPerLearner) : null,
          copies,
          teacherCopies,
          plannedQty,
          billableQty,
          rawPaperItemId,
          rawTonerItemId,
          paperItem.paper_spec_id != null ? Number(paperItem.paper_spec_id) : null,
          printSide,
          bindingType,
          productionDate,
          p.notes ?? null,
          paperSize,
          printingItemId,
          p.machineId ? Number(p.machineId) : null,
          actor.userId,
        ]
      );
      const paperId = Number(ins.rows[0].id);

      const job = await createExamProductionJob(tx, companyId, actor, {
        schoolCustomerId,
        customerName,
        assessmentName,
        className,
paper: { ...p, rawPaperItemId, rawTonerItemId },
        subjectName,
        pages,
        copies,
        teacherCopies,
        printSide,
        productionDate,
        idempotencyKey: input.idempotencyKey ?? null,
      });
      const costStatus =
        job.impressionsUsed > 0 && job.tonerCost <= 0 ? 'unavailable' : 'estimated';
      const costWarnings =
        costStatus === 'unavailable'
          ? JSON.stringify([
              'Toner cost could not be established from a rated yield or material specification; review before invoicing.',
            ])
          : '[]';

      await tx.query(
        `UPDATE exam_papers
            SET production_job_id = $3,
                sheets_used = $4::NUMERIC(19,6),
                impressions_used = $5::NUMERIC(19,6),
                paper_cost = $6::NUMERIC(19,4),
                toner_cost = $7::NUMERIC(19,4),
                cost_status = $8,
                cost_warnings = $9::jsonb
          WHERE company_id = $1 AND id = $2`,
        [
          companyId,
          paperId,
          Number(job.id),
          job.sheetsUsed,
          job.impressionsUsed,
          job.paperCost,
          job.tonerCost,
          costStatus,
          costWarnings,
        ]
      );
      await tx.query(
        `UPDATE printing_jobs SET exam_paper_id = $3 WHERE company_id = $1 AND id = $2`,
        [companyId, Number(job.id), paperId]
      );

      await insertExamPaperEvent(tx, {
        companyId,
        batchId,
        paperId,
        eventType: 'created',
        fromStatus: null,
        toStatus: 'queued',
        actorUserId: actor.userId,
        reason: 'Examination paper created from server-authoritative batch',
        journalTxnId: null,
        invoiceId: null,
        idempotencyKey: input.idempotencyKey
          ? `${input.idempotencyKey}:paper:${paperId}`
          : null,
        metadata: {
          productionJobId: Number(job.id),
          productionJobNumber: job.jobNumber,
          costStatus,
          sheetsUsed: job.sheetsUsed,
          impressionsUsed: job.impressionsUsed,
        },
      });

      createdPapers.push({
        id: String(paperId),
        backendId: paperId,
        batchId,
        examBatchGroupId,
        jobNumber,
        subjectName,
        className,
        assessmentName,
        learnersCount,
        pricePerLearner,
        pages,
        sheetsPerLearner: p.sheetsPerLearner != null ? Number(p.sheetsPerLearner) : undefined,
        copies,
        teacherCopies,
        plannedProductionQuantity: plannedQty,
        billableQuantity: billableQty,
        paperSize,
        printSide,
        bindingType,
        printingItemId: printingItemId != null ? String(printingItemId) : undefined,
        rawPaperItemId: String(rawPaperItemId),
        rawTonerItemId: String(rawTonerItemId),
        sheetsUsed: job.sheetsUsed,
        impressionsUsed: job.impressionsUsed,
        paperCost: job.paperCost,
        tonerCost: job.tonerCost,
        materialCost: job.paperCost + job.tonerCost,
        costStatus,
        costWarnings: JSON.parse(costWarnings),
        status: 'queued',
        productionDate,
        productionJobId: Number(job.id),
        productionJobNumber: job.jobNumber,
        totalAmount: Math.round(learnersCount * pricePerLearner * 10000) / 10000,
      });
    }

    const totals = await tx.query<{ paper: string; toner: string }>(
      `SELECT COALESCE(SUM(paper_cost), 0)::text AS paper,
              COALESCE(SUM(toner_cost), 0)::text AS toner
         FROM exam_papers
        WHERE company_id = $1 AND batch_id = $2`,
      [companyId, batchId]
    );
    await tx.query(
      `UPDATE exam_assessment_batches
          SET total_paper_cost = $3::NUMERIC(19,4),
              total_toner_cost = $4::NUMERIC(19,4)
        WHERE company_id = $1 AND id = $2`,
      [companyId, batchId, totals.rows[0].paper, totals.rows[0].toner]
    );
  }

  const out = {
    batchId: createdBatches[0]?.batchId,
    batches: createdBatches,
    assessmentName,
    className: createdBatches[0]?.className,
    learnersCount: createdBatches[0]?.learnersCount,
    papers: createdPapers,
    examBatchGroupId,
    groupReference,
  };

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_BATCH_CREATED',
    tableName: 'exam_assessment_batches',
    recordId: out.batchId ?? 0,
    newValues: {
      assessmentName,
      classes: createdBatches.map(b => ({
        batchId: b.batchId,
        className: b.className,
        learnersCount: b.learnersCount,
        pricePerLearner: b.pricePerLearner,
      })),
      paperCount: createdPapers.length,
      jobNumbers: createdPapers.map(c => c.jobNumber),
    },
  });

  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 201, { batch: out });
  return out;
}

/* ------------------------------------------------------------------ *
 * Examination batch group — one-click production & consolidated
 * invoicing (Decisions 1-6, delivery-integrity correction).
 *
 * The workflow is a sequence of durable, independently recoverable
 * checkpoints, each in its own transaction and each idempotent:
 *   generateExamGroupProduction  (A: prepare parent job + child links)
 *   completeExamGroupProduction  (B: production completion, exams:qc)
 *   approveExamGroupQc           (C: QC approval / verification, exams:qc)
 *   deliverExamGroupChildren     (D: real attested delivery, exams:deliver)
 *   postExamGroupInvoice         (E: one consolidated invoice, exams:invoice)
 * getExamGroupSummary reports the consolidated batch state.
 * ------------------------------------------------------------------ */

export interface ExamGroupSummary {
  examBatchGroupId: number;
  groupReference: string;
  schoolCustomerId: number;
  assessmentName: string;
  status: string;
  parentJobId: number | null;
  parentJobNumber: string | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  classCount: number;
  subjectCount: number;
  learnerCount: number;
  totalQuantity: number;
  totalCost: number;
  productionCompleted: boolean;
  qcApproved: boolean;
  delivered: boolean;
  invoiced: boolean;
  classes: Array<{
    batchId: number;
    className: string;
    learnersCount: number;
    pricePerLearner: number;
    subjects: Array<{
      paperId: number;
      jobNumber: string;
      productionJobId: number | null;
      subjectName: string;
      copies: number;
      goodCopies: number;
      materialCost: number;
      status: string;
      qcStatus: string;
    }>;
  }>;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

async function loadExamGroupForUpdate(tx: Transaction, companyId: number, groupId: number) {
  const g = await tx.query<any>(
    `SELECT id, company_id, school_customer_id, assessment_name, group_reference, status, invoice_id
       FROM exam_batch_groups
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, groupId]
  );
  if (g.rows.length === 0) {
    throw new AccountingError(404, 'Examination batch group not found in active company', 'EXAM_GROUP_NOT_FOUND');
  }
  return g.rows[0];
}

async function loadGroupPapers(tx: Transaction, companyId: number, groupId: number) {
  return tx.query<any>(
    `SELECT p.id, p.batch_id, p.job_number, p.subject_name, p.pages, p.copies,
            p.good_copies, p.production_job_id, p.status, p.qc_status,
            p.paper_cost::text AS paper_cost, p.toner_cost::text AS toner_cost,
            b.class_name, b.learners_count, b.price_per_learner::text AS price_per_learner
       FROM exam_papers p
       JOIN exam_assessment_batches b
         ON b.company_id = p.company_id AND b.id = p.batch_id
      WHERE p.company_id = $1 AND b.exam_batch_group_id = $2
      ORDER BY b.class_name ASC, p.id ASC
      FOR UPDATE OF p`,
    [companyId, groupId]
  );
}

async function createExamParentJob(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  params: { schoolCustomerId: number; customerName: string; assessmentName: string; groupReference: string }
): Promise<{ id: number; jobNumber: string }> {
  const jobNumber = await nextPrintingNumber(tx, companyId, 'exam_paper', 'JOB-', 4);
  const ins = await tx.query<{ id: number }>(
    `INSERT INTO printing_jobs (
       company_id, job_number, job_type, customer_id, customer_name, title,
       pages, copies, print_side, sheets_used, impressions_used,
       paper_cost, toner_cost, extra_cost, manual_selling_price, job_date, status,
       created_by, notes
     ) VALUES (
       $1, $2, 'exam_batch', $3, $4, $5,
       0, 0, 'Duplex', 0, 0,
       0, 0, 0, 0, $6::DATE, 'queued',
       $7, $8
     ) RETURNING id`,
    [
      companyId,
      jobNumber,
      params.schoolCustomerId,
      params.customerName,
      `${params.assessmentName} — parent production job`,
      todayIso(),
      actor.userId,
      `Examination group ${params.groupReference}`,
    ]
  );
  const id = Number(ins.rows[0].id);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_GROUP_PARENT_JOB_CREATED',
    tableName: 'printing_jobs',
    recordId: id,
    newValues: { jobNumber, groupReference: params.groupReference, assessmentName: params.assessmentName },
  });
  return { id, jobNumber };
}

async function buildExamGroupSummary(
  tx: Transaction,
  companyId: number,
  group: any,
  papers: any[]
): Promise<ExamGroupSummary> {
  let parentJobId: number | null = null;
  let parentJobNumber: string | null = null;
  let invoiceNumber: string | null = null;

  const run = await tx.query<any>(
    `SELECT parent_job_id, invoice_id FROM exam_batch_group_runs
      WHERE company_id = $1 AND exam_batch_group_id = $2`,
    [companyId, group.id]
  );
  if (run.rows[0]?.parent_job_id) {
    parentJobId = Number(run.rows[0].parent_job_id);
    const pj = await tx.query<{ job_number: string }>(
      `SELECT job_number FROM printing_jobs WHERE company_id = $1 AND id = $2`,
      [companyId, parentJobId]
    );
    parentJobNumber = pj.rows[0]?.job_number ?? null;
  }
  if (group.invoice_id) {
    const inv = await tx.query<{ invoice_number: string }>(
      `SELECT invoice_number FROM invoices WHERE company_id = $1 AND id = $2`,
      [companyId, Number(group.invoice_id)]
    );
    invoiceNumber = inv.rows[0]?.invoice_number ?? null;
  }

  const classMap = new Map<number, any>();
  let learnerCount = 0;
  let totalQuantity = 0;
  let totalCost = 0;
  for (const p of papers) {
    const cost = Number(p.paper_cost || 0) + Number(p.toner_cost || 0);
    totalCost += cost;
    totalQuantity += Number(p.copies || 0);
    let cls = classMap.get(p.batch_id);
    if (!cls) {
      cls = {
        batchId: Number(p.batch_id),
        className: p.class_name,
        learnersCount: Number(p.learners_count || 0),
        pricePerLearner: Number(p.price_per_learner || 0),
        subjects: [],
      };
      classMap.set(p.batch_id, cls);
      learnerCount += Number(p.learners_count || 0);
    }
    cls.subjects.push({
      paperId: Number(p.id),
      jobNumber: p.job_number,
      productionJobId: p.production_job_id != null ? Number(p.production_job_id) : null,
      subjectName: p.subject_name,
      copies: Number(p.copies || 0),
      goodCopies: Number(p.good_copies || 0),
      materialCost: cost,
      status: p.status,
      qcStatus: p.qc_status,
    });
  }

  const classes = Array.from(classMap.values());
  const subjectCount = papers.length;
  const productionCompleted = papers.every(p => ['completed', 'qc_passed', 'packed', 'dispatched', 'delivered', 'invoiced'].includes(p.status));
  const qcApproved = papers.every(p => p.qc_status === 'passed' || ['completed', 'qc_passed', 'packed', 'dispatched', 'delivered', 'invoiced'].includes(p.status));
  const delivered = papers.every(p => ['delivered', 'invoiced'].includes(p.status));
  const invoiced = papers.length > 0 && papers.every(p => p.status === 'invoiced');

  return {
    examBatchGroupId: Number(group.id),
    groupReference: group.group_reference,
    schoolCustomerId: Number(group.school_customer_id),
    assessmentName: group.assessment_name,
    status: group.status,
    parentJobId,
    parentJobNumber,
    invoiceId: group.invoice_id != null ? Number(group.invoice_id) : null,
    invoiceNumber,
    classCount: classes.length,
    subjectCount,
    learnerCount,
    totalQuantity,
    totalCost,
    productionCompleted,
    qcApproved,
    delivered,
    invoiced,
    classes,
  };
}

/**
 * Phase A — Generate/Prepare. Creates (once) the parent production job and links
 * every subject child job to it, then records a 'prepared' run. Idempotent.
 */
export async function generateExamGroupProduction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { groupId: number; idempotencyKey?: string | null }
) {
  const route = 'exam_group_generate';
  const claim = await claimPrintingIdempotency(tx, companyId, route, input.idempotencyKey, actor.userId, {
    groupId: input.groupId,
  });
  if (claim.replay) return claim.replay.body.summary as ExamGroupSummary;

  if (!hasPermission(actor.role, 'exams:produce')) {
    throw new AccountingError(403, 'Generating examination production requires the exams:produce permission', 'EXAMS_PRODUCE_PERMISSION_REQUIRED');
  }

  const group = await loadExamGroupForUpdate(tx, companyId, input.groupId);
  const cust = await tx.query<{ company_name: string }>(
    `SELECT company_name FROM customers WHERE company_id = $1 AND id = $2`,
    [companyId, Number(group.school_customer_id)]
  );
  const customerName = cust.rows[0]?.company_name || 'School';

  let run = await tx.query<any>(
    `SELECT id, parent_job_id FROM exam_batch_group_runs WHERE company_id = $1 AND exam_batch_group_id = $2 FOR UPDATE`,
    [companyId, group.id]
  );
  let parentJobId: number | null = run.rows[0]?.parent_job_id != null ? Number(run.rows[0].parent_job_id) : null;

  if (parentJobId == null) {
    const parent = await createExamParentJob(tx, companyId, actor, {
      schoolCustomerId: Number(group.school_customer_id),
      customerName,
      assessmentName: group.assessment_name,
      groupReference: group.group_reference,
    });
    parentJobId = parent.id;

    // Link every subject child job to the parent (idempotent: only NULL links).
    await tx.query(
      `UPDATE printing_jobs j
          SET parent_job_id = $3
         FROM exam_papers p
         JOIN exam_assessment_batches b
           ON b.company_id = p.company_id AND b.id = p.batch_id
        WHERE j.company_id = $1
          AND j.id = p.production_job_id
          AND p.company_id = $1
          AND b.company_id = $1
          AND b.exam_batch_group_id = $2
          AND j.parent_job_id IS NULL`,
      [companyId, group.id, parentJobId]
    );

    if (run.rows[0]) {
      await tx.query(
        `UPDATE exam_batch_group_runs SET parent_job_id = $3, last_checkpoint = 'prepared'
          WHERE company_id = $1 AND exam_batch_group_id = $2`,
        [companyId, group.id, parentJobId]
      );
    } else {
      await tx.query(
        `INSERT INTO exam_batch_group_runs (company_id, exam_batch_group_id, idempotency_key, last_checkpoint, parent_job_id)
         VALUES ($1, $2, $3, 'prepared', $4)`,
        [companyId, group.id, input.idempotencyKey ?? null, parentJobId]
      );
    }
    await tx.query(
      `UPDATE exam_batch_groups SET status = 'prepared' WHERE company_id = $1 AND id = $2 AND status = 'draft'`,
      [companyId, group.id]
    );
  }

  const papers = await loadGroupPapers(tx, companyId, group.id);
  const summary = await buildExamGroupSummary(tx, companyId, group, papers.rows);
  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 201, { summary });
  return summary;
}

/**
 * Checkpoint B — Production completion. Drives every eligible child to
 * 'completed' through the authoritative lifecycle (queued/reserved -> printing
 * -> completed). Never reverses an advanced child; blocks held/cancelled states.
 */
export async function completeExamGroupProduction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { groupId: number; idempotencyKey?: string | null; goodCopiesByPaper?: Record<string, number>; spoiledCopiesByPaper?: Record<string, number> }
) {
  const route = 'exam_group_production';
  const claim = await claimPrintingIdempotency(tx, companyId, route, input.idempotencyKey, actor.userId, { groupId: input.groupId });
  if (claim.replay) return claim.replay.body.summary as ExamGroupSummary;

  if (!hasPermission(actor.role, 'exams:produce') || !hasPermission(actor.role, 'exams:qc')) {
    throw new AccountingError(403, 'Production completion requires both exams:produce and exams:qc permissions', 'EXAMS_PRODUCTION_PERMISSION_REQUIRED');
  }

  const group = await loadExamGroupForUpdate(tx, companyId, input.groupId);
  const papers = await loadGroupPapers(tx, companyId, group.id);

  for (const p of papers.rows) {
    const status = p.status;
    if (['completed', 'qc_passed', 'packed', 'dispatched', 'delivered', 'invoiced'].includes(status)) continue; // already produced
    if (status === 'cancelled' || status === 'reprinted') continue; // excluded from invoicing
    if (status === 'qc_hold') {
      throw new AccountingError(409, `Examination paper ${p.job_number} is on QC hold and must be resolved before batch completion`, 'QC_HOLD_UNRESOLVED');
    }
    const opts = {
      goodCopies: input.goodCopiesByPaper?.[String(p.id)],
      spoiledCopies: input.spoiledCopiesByPaper?.[String(p.id)],
    };
    if (status === 'queued' || status === 'reserved') {
      await updateExamPaperStatus(tx, companyId, actor, Number(p.id), 'printing', {});
    }
    if (status === 'queued' || status === 'reserved' || status === 'printing') {
      await updateExamPaperStatus(tx, companyId, actor, Number(p.id), 'completed', opts);
    }
  }

  await tx.query(
    `UPDATE exam_batch_group_runs
        SET production_completed_at = COALESCE(production_completed_at, NOW()),
            last_checkpoint = 'production_completed'
      WHERE company_id = $1 AND exam_batch_group_id = $2`,
    [companyId, group.id]
  );
  await tx.query(
    `UPDATE exam_batch_groups SET status = 'production_completed'
      WHERE company_id = $1 AND id = $2 AND status IN ('draft', 'prepared')`,
    [companyId, group.id]
  );

  const fresh = await loadExamGroupForUpdate(tx, companyId, group.id);
  const summary = await buildExamGroupSummary(tx, companyId, fresh, (await loadGroupPapers(tx, companyId, group.id)).rows);
  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 200, { summary });
  return summary;
}

/**
 * Checkpoint C — QC approval / verification. Children already at/past
 * completed/qc_passed are verified (qc_status='passed'); the only real
 * transition is qc_hold -> qc_passed for a reworked child. Never skips
 * production and never reverses an advanced child.
 */
export async function approveExamGroupQc(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { groupId: number; idempotencyKey?: string | null; qcNotesByPaper?: Record<string, string> }
) {
  const route = 'exam_group_qc';
  const claim = await claimPrintingIdempotency(tx, companyId, route, input.idempotencyKey, actor.userId, { groupId: input.groupId });
  if (claim.replay) return claim.replay.body.summary as ExamGroupSummary;

  if (!hasPermission(actor.role, 'exams:qc')) {
    throw new AccountingError(403, 'QC approval requires the exams:qc permission', 'EXAMS_QC_PERMISSION_REQUIRED');
  }

  const group = await loadExamGroupForUpdate(tx, companyId, input.groupId);
  const papers = await loadGroupPapers(tx, companyId, group.id);

  for (const p of papers.rows) {
    const status = p.status;
    if (['completed', 'qc_passed', 'packed', 'dispatched', 'delivered', 'invoiced'].includes(status)) continue; // already QC-passed
    if (status === 'cancelled' || status === 'reprinted') continue;
    if (status === 'qc_hold') {
      await updateExamPaperStatus(tx, companyId, actor, Number(p.id), 'qc_passed', {
        qcNotes: input.qcNotesByPaper?.[String(p.id)] ?? 'QC approved after rework',
      });
      continue;
    }
    // queued/reserved/printing must have been completed by checkpoint B.
    throw new AccountingError(409, `Examination paper ${p.job_number} has not completed production (status: ${status})`, 'QC_BEFORE_PRODUCTION');
  }

  await tx.query(
    `UPDATE exam_batch_group_runs
        SET qc_approved_at = COALESCE(qc_approved_at, NOW()), last_checkpoint = 'qc_approved'
      WHERE company_id = $1 AND exam_batch_group_id = $2`,
    [companyId, group.id]
  );
  await tx.query(
    `UPDATE exam_batch_groups SET status = 'qc_approved'
      WHERE company_id = $1 AND id = $2 AND status IN ('draft', 'prepared', 'production_completed')`,
    [companyId, group.id]
  );

  const fresh = await loadExamGroupForUpdate(tx, companyId, group.id);
  const summary = await buildExamGroupSummary(tx, companyId, fresh, (await loadGroupPapers(tx, companyId, group.id)).rows);
  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 200, { summary });
  return summary;
}

/**
 * Checkpoint D — Physical delivery (real, attested). Each eligible child is
 * delivered through deliverExamPaper with reuseExisting, so a retry reuses the
 * original delivery note and never creates a duplicate or loses a real delivery.
 */
export async function deliverExamGroupChildren(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    groupId: number;
    idempotencyKey?: string | null;
    dispatchDate?: string | null;
    recipientName?: string | null;
    driverName?: string | null;
    vehicleReg?: string | null;
    notes?: string | null;
  }
) {
  const route = 'exam_group_deliver';
  const claim = await claimPrintingIdempotency(tx, companyId, route, input.idempotencyKey, actor.userId, { groupId: input.groupId });
  if (claim.replay) return claim.replay.body.summary as ExamGroupSummary;

  if (!hasPermission(actor.role, 'exams:deliver')) {
    throw new AccountingError(403, 'Batch delivery requires the exams:deliver permission', 'EXAMS_DELIVER_PERMISSION_REQUIRED');
  }

  const group = await loadExamGroupForUpdate(tx, companyId, input.groupId);
  const papers = await loadGroupPapers(tx, companyId, group.id);

  for (const p of papers.rows) {
    const status = p.status;
    if (status === 'delivered' || status === 'invoiced') continue; // already delivered
    if (status === 'cancelled' || status === 'reprinted') continue;
    if (!['completed', 'qc_passed', 'packed', 'dispatched'].includes(status)) {
      throw new AccountingError(409, `Examination paper ${p.job_number} is not ready for delivery (status: ${status})`, 'EXAM_PAPER_NOT_READY_FOR_DELIVERY');
    }
    await deliverExamPaper(tx, companyId, actor, Number(p.id), {
      dispatchDate: input.dispatchDate ?? null,
      recipientName: input.recipientName ?? null,
      driverName: input.driverName ?? null,
      vehicleReg: input.vehicleReg ?? null,
      notes: input.notes ?? null,
      reuseExisting: true,
    });
  }

  await tx.query(
    `UPDATE exam_batch_group_runs
        SET delivered_at = COALESCE(delivered_at, NOW()), last_checkpoint = 'delivered'
      WHERE company_id = $1 AND exam_batch_group_id = $2`,
    [companyId, group.id]
  );
  await tx.query(
    `UPDATE exam_batch_groups SET status = 'delivered'
      WHERE company_id = $1 AND id = $2 AND status IN ('draft', 'prepared', 'production_completed', 'qc_approved')`,
    [companyId, group.id]
  );

  const fresh = await loadExamGroupForUpdate(tx, companyId, group.id);
  const summary = await buildExamGroupSummary(tx, companyId, fresh, (await loadGroupPapers(tx, companyId, group.id)).rows);
  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 200, { summary });
  return summary;
}

/**
 * Checkpoint E — Invoice posting. One consolidated school invoice per group,
 * per-learner/per-class lines (Decision 3), posted through the existing sales
 * service and linked to the delivered papers (single WIP->COGS relief each).
 */
export async function postExamGroupInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { groupId: number; idempotencyKey?: string | null; includeTax?: boolean; taxRate?: number; notes?: string | null }
) {
  const route = 'exam_group_invoice';
  const claim = await claimPrintingIdempotency(tx, companyId, route, input.idempotencyKey, actor.userId, { groupId: input.groupId });
  if (claim.replay) return claim.replay.body.summary as ExamGroupSummary;

  if (!hasPermission(actor.role, 'exams:invoice')) {
    throw new AccountingError(403, 'Batch invoicing requires the exams:invoice permission', 'EXAMS_INVOICE_PERMISSION_REQUIRED');
  }

  const group = await loadExamGroupForUpdate(tx, companyId, input.groupId);
  if (group.invoice_id) {
    // Already invoiced: idempotent replay of the completed checkpoint.
    const summary = await buildExamGroupSummary(tx, companyId, group, (await loadGroupPapers(tx, companyId, group.id)).rows);
    await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 200, { summary });
    return summary;
  }

  const papers = await loadGroupPapers(tx, companyId, group.id);
  const deliveredPapers = papers.rows.filter((p: any) => p.status === 'delivered' && p.invoice_id == null);
  const notDelivered = papers.rows.filter((p: any) => !['delivered', 'invoiced', 'cancelled', 'reprinted'].includes(p.status));
  if (notDelivered.length > 0) {
    throw new AccountingError(409, `${notDelivered.length} examination paper(s) are not delivered and cannot be invoiced`, 'EXAM_GROUP_NOT_DELIVERED');
  }
  if (deliveredPapers.length === 0) {
    throw new AccountingError(409, 'No delivered examination papers are available to invoice', 'EXAM_GROUP_NO_DELIVERED');
  }

  // Per-learner, per-class lines (no duplicate subject charges).
  const classMap = new Map<number, { className: string; learners: number; rate: number }>();
  for (const p of deliveredPapers) {
    let cls = classMap.get(p.batch_id);
    if (!cls) {
      cls = { className: p.class_name, learners: Number(p.learners_count || p.copies), rate: Number(p.price_per_learner || 0) };
      classMap.set(p.batch_id, cls);
    }
  }
  const lines = Array.from(classMap.values()).map((c, idx) => ({
    id: `exg-${Date.now()}-${idx}`,
    description: c.className,
    quantity: c.learners,
    rate: c.rate,
    amount: Math.round(c.learners * c.rate * 10000) / 10000,
    taxable: Boolean(input.includeTax),
  }));

  const today = todayIso();
  const due = new Date();
  due.setDate(due.getDate() + 30);
  const taxRate = input.includeTax ? (input.taxRate ?? 0) : 0;

  const created = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
    customerId: Number(group.school_customer_id),
    invoiceDate: today,
    dueDate: due.toISOString().slice(0, 10),
    terms: 'Net 30',
    taxRate,
    notes:
      input.notes ||
      `Consolidated school examination invoice for ${group.assessment_name} (group ${group.group_reference}).`,
    idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:invoice` : null,
    lines: lines.map(l => ({ description: l.description, quantity: l.quantity, rate: l.rate, taxable: l.taxable })),
  });
  const invoiceId = Number(created.invoice.id);
  const invoiceNumber = created.invoice.invoiceNumber;

  // Authoritative exam linkage + single WIP->COGS relief per delivered paper.
  await linkExamPapersToInvoice(tx, companyId, actor, {
    invoiceId,
    customerId: Number(group.school_customer_id),
    paperIds: deliveredPapers.map((p: any) => Number(p.id)),
  });

  await tx.query(
    `UPDATE exam_batch_groups SET invoice_id = $3, status = 'invoiced' WHERE company_id = $1 AND id = $2`,
    [companyId, group.id, invoiceId]
  );
  await tx.query(
    `UPDATE exam_assessment_batches SET invoice_id = $3
      WHERE company_id = $1 AND exam_batch_group_id = $2`,
    [companyId, group.id, invoiceId]
  );
  await tx.query(
    `UPDATE exam_batch_group_runs
        SET invoice_id = $3, invoiced_at = NOW(), last_checkpoint = 'invoiced', completed_at = NOW()
      WHERE company_id = $1 AND exam_batch_group_id = $2`,
    [companyId, group.id, invoiceId]
  );

  const fresh = await loadExamGroupForUpdate(tx, companyId, group.id);
  const summary = await buildExamGroupSummary(tx, companyId, fresh, (await loadGroupPapers(tx, companyId, group.id)).rows);
  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 201, { summary });
  return summary;
}

/** Consolidated batch summary (read-only). */
export async function getExamGroupSummary(tx: Transaction, companyId: number, groupId: number): Promise<ExamGroupSummary> {
  const group = await loadExamGroupForUpdate(tx, companyId, groupId);
  const papers = await loadGroupPapers(tx, companyId, group.id);
  return buildExamGroupSummary(tx, companyId, group, papers.rows);
}

export interface ExamGroupListItem {
  examBatchGroupId: number;
  groupReference: string;
  schoolCustomerId: number;
  assessmentName: string;
  status: string;
  invoiceId: number | null;
  invoiceNumber: string | null;
  parentJobNumber: string | null;
  classCount: number;
  subjectCount: number;
  batchIds: number[];
}

/**
 * Server-backed group resolution. The persisted group relationship (not a
 * session-global "most recent" id) is the authoritative source, so the UI can
 * resolve the group that belongs to the currently selected examination and
 * reopen existing groups after refresh or restart. RLS scopes every row to the
 * caller's company.
 */
export async function listExamGroups(
  tx: Transaction,
  companyId: number,
  filters: { schoolCustomerId?: number | null; assessmentName?: string | null } = {}
): Promise<ExamGroupListItem[]> {
  const params: any[] = [companyId];
  let where = 'g.company_id = $1';
  if (filters.schoolCustomerId != null && Number.isInteger(Number(filters.schoolCustomerId))) {
    params.push(Number(filters.schoolCustomerId));
    where += ` AND g.school_customer_id = $${params.length}`;
  }
  if (filters.assessmentName != null && String(filters.assessmentName).trim()) {
    params.push(String(filters.assessmentName).trim());
    where += ` AND g.assessment_name = $${params.length}`;
  }
  const res = await tx.query<any>(
    `SELECT g.id, g.group_reference, g.school_customer_id, g.assessment_name, g.status, g.invoice_id,
            (SELECT COUNT(*)::int FROM exam_assessment_batches b
              WHERE b.company_id = g.company_id AND b.exam_batch_group_id = g.id) AS class_count,
            (SELECT COUNT(*)::int FROM exam_papers p
              JOIN exam_assessment_batches b ON b.company_id = p.company_id AND b.id = p.batch_id
              WHERE p.company_id = g.company_id AND b.exam_batch_group_id = g.id) AS subject_count,
            (SELECT array_agg(b.id ORDER BY b.id) FROM exam_assessment_batches b
              WHERE b.company_id = g.company_id AND b.exam_batch_group_id = g.id) AS batch_ids,
            (SELECT j.job_number FROM printing_jobs j
              JOIN exam_batch_group_runs r ON r.company_id = j.company_id AND r.parent_job_id = j.id
              WHERE r.company_id = g.company_id AND r.exam_batch_group_id = g.id LIMIT 1) AS parent_job_number,
            (SELECT i.invoice_number FROM invoices i
              WHERE i.company_id = g.company_id AND i.id = g.invoice_id) AS invoice_number
       FROM exam_batch_groups g
      WHERE ${where}
      ORDER BY g.created_at DESC, g.id DESC`,
    params
  );
  return res.rows.map((r: any) => ({
    examBatchGroupId: Number(r.id),
    groupReference: r.group_reference,
    schoolCustomerId: Number(r.school_customer_id),
    assessmentName: r.assessment_name,
    status: r.status,
    invoiceId: r.invoice_id != null ? Number(r.invoice_id) : null,
    invoiceNumber: r.invoice_number ?? null,
    parentJobNumber: r.parent_job_number ?? null,
    classCount: Number(r.class_count ?? 0),
    subjectCount: Number(r.subject_count ?? 0),
    batchIds: Array.isArray(r.batch_ids) ? r.batch_ids.map(Number) : [],
  }));
}

/**
 * Authoritative batch -> group resolution. The selected examination batch's
 * persisted `exam_batch_group_id` is the only source of group identity. Fails
 * closed (no fallback, no guessing) when the relationship is missing,
 * inconsistent, or belongs to another school.
 */
export async function getExamGroupForBatch(tx: Transaction, companyId: number, batchId: number) {
  const res = await tx.query<any>(
    `SELECT b.id AS batch_id, b.school_customer_id, b.exam_batch_group_id,
            g.id AS group_id, g.group_reference, g.school_customer_id AS group_school,
            g.assessment_name, g.status
       FROM exam_assessment_batches b
       LEFT JOIN exam_batch_groups g
         ON g.company_id = b.company_id AND g.id = b.exam_batch_group_id
      WHERE b.company_id = $1 AND b.id = $2`,
    [companyId, batchId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Examination batch not found in active company', 'EXAM_BATCH_NOT_FOUND');
  }
  const r = res.rows[0];
  if (r.exam_batch_group_id == null) {
    throw new AccountingError(
      409,
      'The selected examination batch has not been prepared into a production group',
      'EXAM_BATCH_GROUP_MISSING'
    );
  }
  if (r.group_id == null) {
    // exam_batch_group_id is set but the group row is inaccessible/inconsistent.
    throw new AccountingError(409, 'The examination batch group relationship is inconsistent', 'EXAM_GROUP_INCONSISTENT');
  }
  if (Number(r.group_school) !== Number(r.school_customer_id)) {
    // Fail closed: the group belongs to a different school than the batch.
    throw new AccountingError(409, 'The examination batch group belongs to a different school', 'EXAM_GROUP_SCHOOL_MISMATCH');
  }
  return {
    batchId: Number(r.batch_id),
    examBatchGroupId: Number(r.group_id),
    groupReference: r.group_reference,
    schoolCustomerId: Number(r.school_customer_id),
    assessmentName: r.assessment_name,
    status: r.status,
  };
}

/* ------------------------------------------------------------------ *
 * Printing Contracts — read + lifecycle (amend / activate / cancel /
 * renew / assessment add-remove-update / complete & revenue recognition)
 *
 * These power the contextual "advanced options" on the Printing Contracts
 * page. Every mutation is company-isolated, permission-guarded at the
 * route layer, audited, and — where it moves money — posted through the
 * same double-entry engine the rest of the ledger uses.
 * ------------------------------------------------------------------ */

type ContractRow = {
  id: number;
  contract_number: string;
  school_customer_id: number;
  title: string;
  academic_year: string;
  start_date: string;
  end_date: string;
  total_prepaid_amount: string;
  total_assessments: number;
  remaining_balance: string;
  completed_assessments: number;
  deposit_bank_account_id: number;
  liability_account_id: number;
  status: string;
  notes: string | null;
  expected_candidates?: number | null;
  assessment_type_id?: string | null;
  assessment_type_name?: string | null;
  pricing_model?: string | null;
  charge_per_candidate?: string | null;
  print_sides?: string | null;
  activated_at?: string | null;
  activated_by?: number | null;
  completed_at?: string | null;
  completed_by?: number | null;
  suspended_at?: string | null;
  suspended_by?: number | null;
  suspension_reason?: string | null;
  resumed_at?: string | null;
  resumed_by?: number | null;
  renewal_of_contract_id?: number | null;
  customer_acceptance_id?: number | null;
  customer_signed_at?: string | null;
  deposit_invoice_id?: number | null;
  deposit_invoice_number?: string | null;
  branch_id?: number | null;
  unallocated_amount?: string;
  allocated_amount?: string;
  credit_balance?: boolean;
  funding_source?: string;
  topup_amount?: string;
  released_to_advance_amount?: string;
  forfeited_amount?: string;
  deposit_journal_txn_id?: number | null;
  signatures_json?: any;
  updated_at?: string | null;
};

type MilestoneRow = {
  id: number;
  contract_id: number;
  assessment_number: number;
  label: string;
  scheduled_date: string;
  agreed_amount: string;
  raw_paper_item_id: number | null;
  raw_toner_item_id: number | null;
  learners_count?: number | null;
  pages_per_learner?: number | null;
  sheets_per_learner?: number | null;
  actual_pages_per_learner?: number | null;
  actual_sheets_per_learner?: number | null;
  waste_sheets?: string | null;
  waste_pages?: string | null;
  completion_receipt_number?: string | null;
  estimated_sheets: string;
  estimated_impressions: string;
  paper_cost: string;
  toner_cost: string;
  total_cost: string | number;
  profit: string | number;
  status: string;
  completed_date: string | null;
  journal_txn_id: number | null;
  linked_invoice_id: number | null;
  linked_invoice_number?: string | null;
  exam_batch_note: string | null;
};

function toNum(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

async function loadContract(
  tx: Transaction,
  companyId: number,
  contractId: number,
  forUpdate = false
): Promise<ContractRow> {
  const res = await tx.query<ContractRow>(
    `SELECT id, contract_number, school_customer_id, branch_id, title, academic_year,
            start_date::text AS start_date, end_date::text AS end_date,
            total_prepaid_amount::text AS total_prepaid_amount, total_assessments,
            remaining_balance::text AS remaining_balance, completed_assessments,
            deposit_bank_account_id, liability_account_id,
            deposit_invoice_id, deposit_invoice_number,
            unallocated_amount::text AS unallocated_amount,
            allocated_amount::text AS allocated_amount,
            credit_balance, status, notes,
            COALESCE(funding_source, 'customer_advance') AS funding_source,
            COALESCE(topup_amount, 0)::text AS topup_amount,
            COALESCE(released_to_advance_amount, 0)::text AS released_to_advance_amount,
            COALESCE(forfeited_amount, 0)::text AS forfeited_amount,
            deposit_journal_txn_id,
            expected_candidates, assessment_type_id, assessment_type_name,
            pricing_model, charge_per_candidate::text AS charge_per_candidate, print_sides,
            activated_at, activated_by, completed_at, completed_by,
            suspended_at, suspended_by, suspension_reason,
            resumed_at, resumed_by, renewal_of_contract_id, customer_acceptance_id,
            (SELECT MAX(signed_at)::text FROM contract_signatures cs
              WHERE cs.company_id = printing_contracts.company_id
                AND cs.contract_id = printing_contracts.id
                AND cs.signer_role = 'customer') AS customer_signed_at,
            (SELECT json_agg(json_build_object(
                      'signer_role', cs.signer_role,
                      'signer_name', cs.signer_name,
                      'method', cs.method,
                      'signature_data', cs.signature_data,
                      'signed_at', cs.signed_at::text
                    ) ORDER BY cs.signed_at DESC, cs.id DESC)
               FROM contract_signatures cs
              WHERE cs.company_id = printing_contracts.company_id
                AND cs.contract_id = printing_contracts.id) AS signatures_json,
            updated_at::text AS updated_at
       FROM printing_contracts
      WHERE company_id = $1 AND id = $2
      ${forUpdate ? 'FOR UPDATE' : ''}`,
    [companyId, contractId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Printing contract not found in active company', 'CONTRACT_NOT_FOUND');
  }
  return res.rows[0];
}

async function loadMilestones(tx: Transaction, companyId: number, contractId: number): Promise<MilestoneRow[]> {
  const res = await tx.query<MilestoneRow>(
    `SELECT id, contract_id, assessment_number, label, scheduled_date::text AS scheduled_date,
            agreed_amount, raw_paper_item_id, raw_toner_item_id,
            learners_count, pages_per_learner, sheets_per_learner,
            actual_pages_per_learner, actual_sheets_per_learner,
            waste_sheets::text AS waste_sheets, waste_pages::text AS waste_pages,
            completion_receipt_number,
            estimated_sheets, estimated_impressions, paper_cost, toner_cost, total_cost, profit, status,
            completed_date::text AS completed_date, journal_txn_id, linked_invoice_id,
            linked_invoice_number, exam_batch_note
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY assessment_number ASC`,
    [companyId, contractId]
  );
  return res.rows;
}

function serializeMilestone(m: MilestoneRow) {
  return {
    id: m.id,
    assessmentNumber: Number(m.assessment_number),
    label: m.label,
    scheduledDate: m.scheduled_date,
    agreedAmount: toNum(m.agreed_amount),
    rawPaperItemId: m.raw_paper_item_id != null ? String(m.raw_paper_item_id) : undefined,
    rawTonerItemId: m.raw_toner_item_id != null ? String(m.raw_toner_item_id) : undefined,
    learnersCount: m.learners_count != null ? Number(m.learners_count) : undefined,
    pagesPerLearner: m.pages_per_learner != null ? Number(m.pages_per_learner) : undefined,
    sheetsPerLearner: m.sheets_per_learner != null ? Number(m.sheets_per_learner) : undefined,
    actualPagesPerLearner: m.actual_pages_per_learner != null ? Number(m.actual_pages_per_learner) : undefined,
    actualSheetsPerLearner: m.actual_sheets_per_learner != null ? Number(m.actual_sheets_per_learner) : undefined,
    wasteSheets: m.waste_sheets != null ? toNum(m.waste_sheets) : 0,
    wastePages: m.waste_pages != null ? toNum(m.waste_pages) : 0,
    completionReceiptNumber: m.completion_receipt_number ?? undefined,
    estimatedSheets: toNum(m.estimated_sheets),
    estimatedImpressions: toNum(m.estimated_impressions),
    paperCost: toNum(m.paper_cost),
    tonerCost: toNum(m.toner_cost),
    totalCost: toNum(m.total_cost),
    profit: toNum(m.profit),
    status: m.status,
    completedDate: m.completed_date ?? undefined,
    examBatchNote: m.exam_batch_note ?? undefined,
    backendInvoiceId: m.linked_invoice_id != null ? Number(m.linked_invoice_id) : undefined,
    linkedInvoiceNumber: m.linked_invoice_number ?? undefined,
    journalTxnId: m.journal_txn_id != null ? Number(m.journal_txn_id) : undefined,
  };
}

async function hydrateContract(
  tx: Transaction,
  companyId: number,
  row: ContractRow,
  milestones?: MilestoneRow[]
) {
  const ms = milestones ?? (await loadMilestones(tx, companyId, row.id));
  return {
    id: String(row.id),
    backendId: Number(row.id),
    contractNumber: row.contract_number,
    schoolCustomerId: String(row.school_customer_id),
    title: row.title,
    academicYear: row.academic_year,
    startDate: row.start_date,
    endDate: row.end_date,
    totalPrepaidAmount: toNum(row.total_prepaid_amount),
    totalAssessments: Number(row.total_assessments),
    remainingBalance: toNum(row.remaining_balance),
    completedAssessments: Number(row.completed_assessments),
    depositBankAccountId: String(row.deposit_bank_account_id),
    liabilityAccountId: Number(row.liability_account_id),
    status: row.status,
    notes: row.notes ?? undefined,
    expectedCandidates: row.expected_candidates != null ? Number(row.expected_candidates) : undefined,
    assessmentTypeId: row.assessment_type_id ?? undefined,
    assessmentTypeName: row.assessment_type_name ?? undefined,
    pricingModel: row.pricing_model ?? undefined,
    chargePerCandidate: row.charge_per_candidate != null ? toNum(row.charge_per_candidate) : undefined,
    printSpec: row.print_sides ? { sides: row.print_sides } : undefined,
    activatedAt: row.activated_at ?? undefined,
    activatedBy: row.activated_by != null ? Number(row.activated_by) : undefined,
    completedAt: row.completed_at ?? undefined,
    completedBy: row.completed_by != null ? Number(row.completed_by) : undefined,
    suspendedAt: row.suspended_at ?? undefined,
    suspendedBy: row.suspended_by != null ? Number(row.suspended_by) : undefined,
    suspensionReason: row.suspension_reason ?? undefined,
    resumedAt: row.resumed_at ?? undefined,
    resumedBy: row.resumed_by != null ? Number(row.resumed_by) : undefined,
    renewalOfContractId:
      row.renewal_of_contract_id != null ? Number(row.renewal_of_contract_id) : undefined,
    customerAcceptanceId:
      row.customer_acceptance_id != null ? Number(row.customer_acceptance_id) : undefined,
    customerSignedAt: row.customer_signed_at ?? undefined,
    ...(() => {
      const rawSigs: any[] = Array.isArray(row.signatures_json)
        ? row.signatures_json
        : typeof row.signatures_json === 'string'
          ? (() => {
              try {
                const parsed = JSON.parse(row.signatures_json);
                return Array.isArray(parsed) ? parsed : [];
              } catch {
                return [];
              }
            })()
          : [];
      const toBlock = (role: 'company' | 'customer', fallbackRole: string) => {
        const s = rawSigs.find((item: any) => item?.signer_role === role);
        if (!s) return undefined;
        const rawData = typeof s.signature_data === 'string' ? s.signature_data.trim() : '';
        const isImg = rawData.startsWith('data:image');
        return {
          name: String(s.signer_name || ''),
          role: fallbackRole,
          method: String(s.method || ''),
          signatureDataUrl: isImg ? rawData : null,
          signatureText: !isImg && rawData ? rawData : null,
          signedAt: s.signed_at ? String(s.signed_at).slice(0, 10) : '',
        };
      };
      const companySig = toBlock('company', 'Authorised signatory');
      const customerSig = toBlock('customer', 'Authorised signatory');
      const lifecycle = String(row.status || '').trim().toLowerCase();
      const fullySigned =
        Boolean(companySig && customerSig) ||
        ['active', 'completed', 'exhausted'].includes(lifecycle);
      return {
        ...(companySig || customerSig
          ? {
              signatures: {
                company: companySig,
                customer: customerSig,
              },
            }
          : {}),
        fullySigned,
      };
    })(),
    depositInvoiceId: row.deposit_invoice_id != null ? Number(row.deposit_invoice_id) : undefined,
    depositBackendInvoiceId:
      row.deposit_invoice_id != null ? Number(row.deposit_invoice_id) : undefined,
    depositInvoiceNumber: row.deposit_invoice_number ?? undefined,
    unallocatedAmount: row.unallocated_amount != null ? toNum(row.unallocated_amount) : undefined,
    allocatedAmount: row.allocated_amount != null ? toNum(row.allocated_amount) : undefined,
    fundingSource: (row.funding_source || 'customer_advance') as 'customer_advance' | 'legacy_wallet',
    topUpAmount: row.topup_amount != null ? toNum(row.topup_amount) : 0,
    releasedToAdvanceAmount: row.released_to_advance_amount != null ? toNum(row.released_to_advance_amount) : 0,
    forfeitedAmount: row.forfeited_amount != null ? toNum(row.forfeited_amount) : 0,
    creditBalance: row.credit_balance === true,
    updatedAt: row.updated_at ?? undefined,
    source: 'backend' as const,
    assessments: ms.map(serializeMilestone),
  };
}

export async function listPrintingContracts(tx: Transaction, companyId: number) {
  // One query for contracts, one for all milestones — no per-row N+1 (G-19).
  const res = await tx.query<ContractRow>(
    `SELECT id, contract_number, school_customer_id, title, academic_year,
            start_date::text AS start_date, end_date::text AS end_date,
            total_prepaid_amount::text AS total_prepaid_amount, total_assessments,
            remaining_balance::text AS remaining_balance, completed_assessments,
            deposit_bank_account_id, liability_account_id,
            deposit_invoice_id, deposit_invoice_number,
            unallocated_amount::text AS unallocated_amount,
            allocated_amount::text AS allocated_amount,
            credit_balance, status, notes,
            COALESCE(funding_source, 'customer_advance') AS funding_source,
            COALESCE(topup_amount, 0)::text AS topup_amount,
            COALESCE(released_to_advance_amount, 0)::text AS released_to_advance_amount,
            COALESCE(forfeited_amount, 0)::text AS forfeited_amount,
            deposit_journal_txn_id,
            expected_candidates, assessment_type_id, assessment_type_name,
            pricing_model, charge_per_candidate::text AS charge_per_candidate, print_sides,
            activated_at, activated_by, completed_at, completed_by,
            suspended_at, suspended_by, suspension_reason,
            resumed_at, resumed_by, renewal_of_contract_id, customer_acceptance_id,
            (SELECT MAX(signed_at)::text FROM contract_signatures cs
              WHERE cs.company_id = printing_contracts.company_id
                AND cs.contract_id = printing_contracts.id
                AND cs.signer_role = 'customer') AS customer_signed_at,
            (SELECT json_agg(json_build_object(
                      'signer_role', cs.signer_role,
                      'signer_name', cs.signer_name,
                      'method', cs.method,
                      'signature_data', cs.signature_data,
                      'signed_at', cs.signed_at::text
                    ) ORDER BY cs.signed_at DESC, cs.id DESC)
               FROM contract_signatures cs
              WHERE cs.company_id = printing_contracts.company_id
                AND cs.contract_id = printing_contracts.id) AS signatures_json,
            updated_at::text AS updated_at
       FROM printing_contracts
      WHERE company_id = $1
      ORDER BY id DESC`,
    [companyId]
  );

  if (res.rows.length === 0) return [];

  const milestones = await tx.query<MilestoneRow & { contract_id: number }>(
    `SELECT id, contract_id, assessment_number, label,
            scheduled_date::text AS scheduled_date, agreed_amount,
            raw_paper_item_id, raw_toner_item_id,
            learners_count, pages_per_learner, sheets_per_learner,
            actual_pages_per_learner, actual_sheets_per_learner,
            waste_sheets::text AS waste_sheets, waste_pages::text AS waste_pages,
            completion_receipt_number,
            estimated_sheets, estimated_impressions, paper_cost, toner_cost, total_cost, profit, status,
            completed_date::text AS completed_date, journal_txn_id, linked_invoice_id,
            linked_invoice_number, exam_batch_note
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = ANY($2::BIGINT[])
      ORDER BY contract_id ASC, assessment_number ASC`,
    [companyId, res.rows.map(r => Number(r.id))]
  );

  const byContract = new Map<number, MilestoneRow[]>();
  for (const m of milestones.rows) {
    const key = Number(m.contract_id);
    const list = byContract.get(key) ?? [];
    list.push(m);
    byContract.set(key, list);
  }

  const out = [];
  for (const row of res.rows) {
    out.push(await hydrateContract(tx, companyId, row, byContract.get(Number(row.id)) ?? []));
  }
  return out;
}

export async function getPrintingContract(tx: Transaction, companyId: number, contractId: number) {
  const row = await loadContract(tx, companyId, contractId);
  return hydrateContract(tx, companyId, row);
}

export interface AmendPrintingContractInput {
  title?: string;
  academicYear?: string;
  startDate?: string;
  endDate?: string;
  notes?: string | null;
}

export async function amendPrintingContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: AmendPrintingContractInput
) {
  const row = await loadContract(tx, companyId, contractId, true);
  if (row.status !== 'draft') {
    throw new AccountingError(
      409,
      'Formal amendments must use the amendment workflow',
      'AMENDMENT_WORKFLOW_REQUIRED'
    );
  }

  const title = input.title !== undefined ? String(input.title).trim() : row.title;
  if (!title) throw new AccountingError(400, 'Contract title is required', 'TITLE_REQUIRED');

  const academicYear =
    input.academicYear !== undefined ? String(input.academicYear).trim() : row.academic_year;
  const startDate =
    input.startDate !== undefined ? assertIsoDate(input.startDate, 'startDate') : row.start_date;
  const endDate = input.endDate !== undefined ? assertIsoDate(input.endDate, 'endDate') : row.end_date;
  if (endDate < startDate) {
    throw new AccountingError(400, 'endDate cannot be earlier than startDate', 'INVALID_DATE_RANGE');
  }
  const notes = input.notes !== undefined ? input.notes ?? null : row.notes;

  await tx.query(
    `UPDATE printing_contracts
        SET title = $1, academic_year = $2, start_date = $3::DATE, end_date = $4::DATE, notes = $5
      WHERE company_id = $6 AND id = $7`,
    [title, academicYear || `${startDate.slice(0, 4)}`, startDate, endDate, notes, companyId, contractId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_AMENDED',
    tableName: 'printing_contracts',
    recordId: contractId,
    newValues: { title, academicYear, startDate, endDate },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function requestContractAmendment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: {
    amendmentType: 'terms' | 'schedule' | 'amount';
    reason: string;
    title?: string;
    academicYear?: string;
    startDate?: string;
    endDate?: string;
    notes?: string | null;
    assessments?: Array<{
      assessmentNumber: number;
      label?: string;
      scheduledDate?: string;
      agreedAmount?: string | number;
    }>;
  }
) {
  const row = await loadContract(tx, companyId, contractId, true);

  if (row.status === 'draft') {
    throw new AccountingError(409, 'Draft contracts can be amended directly', 'DRAFT_AMENDMENT_DIRECT');
  }
  // Immutability is defined centrally in contractLifecycle.ts.
  if (isImmutable(row.status as PrintingContractStatus)) {
    throw new AccountingError(409, 'Contract cannot be amended in its current status', 'INVALID_CONTRACT_STATUS');
  }

  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'An amendment reason is required', 'AMENDMENT_REASON_REQUIRED');
  }

  const oldValues = {
    title: row.title,
    academicYear: row.academic_year,
    startDate: row.start_date,
    endDate: row.end_date,
    notes: row.notes,
  };
  const newValues = {
    title: input.title !== undefined ? String(input.title).trim() : row.title,
    academicYear:
      input.academicYear !== undefined ? String(input.academicYear).trim() : row.academic_year,
    startDate:
      input.startDate !== undefined ? assertIsoDate(input.startDate, 'startDate') : row.start_date,
    endDate: input.endDate !== undefined ? assertIsoDate(input.endDate, 'endDate') : row.end_date,
    notes: input.notes !== undefined ? input.notes ?? null : row.notes,
    assessments: input.assessments ?? [],
  };
  if (newValues.endDate < newValues.startDate) {
    throw new AccountingError(400, 'endDate cannot be earlier than startDate', 'INVALID_DATE_RANGE');
  }
  if (!newValues.title) {
    throw new AccountingError(400, 'Contract title is required', 'TITLE_REQUIRED');
  }

  const versionRes = await tx.query<{ next: number }>(
    `SELECT COALESCE(MAX(version), 0) + 1 AS next
       FROM contract_amendments
      WHERE company_id = $1 AND contract_id = $2`,
    [companyId, contractId]
  );
  const version = Number(versionRes.rows[0].next);

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO contract_amendments (
       company_id, contract_id, version, amendment_type, reason,
       old_values, new_values, status, requested_by
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, 'pending_acceptance', $8)
     RETURNING id`,
    [
      companyId,
      contractId,
      version,
      input.amendmentType,
      reason,
      JSON.stringify(oldValues),
      JSON.stringify(newValues),
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_AMENDMENT_REQUESTED',
    tableName: 'contract_amendments',
    recordId: Number(ins.rows[0].id),
    newValues: { contractId, version, amendmentType: input.amendmentType, reason },
  });

  return {
    id: Number(ins.rows[0].id),
    contractId,
    version,
    status: 'pending_acceptance' as const,
    amendmentType: input.amendmentType,
  };
}

export async function approveContractAmendment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  amendmentId: number,
  approvalRequestId?: number | null
) {
  const amendmentRes = await tx.query<any>(
    `SELECT * FROM contract_amendments WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, amendmentId]
  );
  if (amendmentRes.rows.length === 0) {
    throw new AccountingError(404, 'Contract amendment not found', 'AMENDMENT_NOT_FOUND');
  }
  const amendment = amendmentRes.rows[0];
  if (String(amendment.status) !== 'pending_acceptance') {
    throw new AccountingError(409, 'Amendment is not pending acceptance', 'AMENDMENT_NOT_PENDING');
  }
  if (Number(amendment.requested_by) === Number(actor.userId)) {
    throw new AccountingError(409, 'You cannot approve your own amendment', 'SELF_APPROVAL_FORBIDDEN');
  }

  const contractId = Number(amendment.contract_id);
  const row = await loadContract(tx, companyId, contractId, true);
  if (['cancelled', 'completed', 'exhausted'].includes(row.status)) {
    throw new AccountingError(409, 'Contract cannot be amended in its current status', 'INVALID_CONTRACT_STATUS');
  }

  const acceptance = await tx.query<{ id: number }>(
    `SELECT id FROM contract_acceptances
      WHERE company_id = $1 AND contract_id = $2 AND outcome = 'accepted'
        AND document_version = $3
      ORDER BY accepted_at DESC
      LIMIT 1`,
    [companyId, contractId, String(amendment.version)]
  );
  if (acceptance.rows.length === 0) {
    throw new AccountingError(409, 'Customer acceptance is required', 'CUSTOMER_ACCEPTANCE_REQUIRED');
  }

  const approval = approvalRequestId
    ? await tx.query<any>(
        `SELECT * FROM approval_requests WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, approvalRequestId]
      )
    : await tx.query<any>(
        `SELECT * FROM approval_requests
          WHERE company_id = $1 AND action_type = 'contract_amendment'
            AND entity_type = 'printing_contract' AND entity_id = $2
            AND status = 'approved' AND consumed_at IS NULL
          ORDER BY decided_at DESC
          LIMIT 1
          FOR UPDATE`,
        [companyId, contractId]
      );

  if (approval.rows.length === 0) {
    throw new AccountingError(409, 'An approved amendment request is required', 'AMENDMENT_APPROVAL_REQUIRED');
  }
  const apr = approval.rows[0];
  if (String(apr.action_type) !== 'contract_amendment' || Number(apr.entity_id) !== contractId) {
    throw new AccountingError(400, 'Approval does not match this contract', 'APPROVAL_MISMATCH');
  }
  if (String(apr.status) !== 'approved') {
    throw new AccountingError(409, 'Approval is not approved', 'APPROVAL_NOT_APPROVED');
  }
  if (apr.consumed_at) {
    throw new AccountingError(409, 'Approval has already been consumed', 'APPROVAL_ALREADY_CONSUMED');
  }

  const nv = amendment.new_values || {};
  const newTitle = nv.title ?? row.title;
  const newAcademicYear = nv.academicYear ?? row.academic_year;
  const newStartDate = nv.startDate ?? row.start_date;
  const newEndDate = nv.endDate ?? row.end_date;
  const newNotes = nv.notes !== undefined ? nv.notes : row.notes;
  if (newEndDate < newStartDate) {
    throw new AccountingError(400, 'endDate cannot be earlier than startDate', 'INVALID_DATE_RANGE');
  }

  await tx.query(
    `UPDATE printing_contracts
        SET title = $3,
            academic_year = $4,
            start_date = $5::DATE,
            end_date = $6::DATE,
            notes = $7
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, newTitle, newAcademicYear || `${newStartDate.slice(0, 4)}`, newStartDate, newEndDate, newNotes]
  );

  if (Array.isArray(nv.assessments)) {
    for (const change of nv.assessments) {
      let nextAgreedStr: string | null = null;
      if (change.agreedAmount != null) {
        const agreed4 = parseDecimal4(change.agreedAmount);
        if (agreed4 < 0n) {
          throw new AccountingError(400, 'Amendment agreedAmount cannot be negative', 'INVALID_AMOUNT');
        }
        nextAgreedStr = formatDecimal4(agreed4);
      }
      await tx.query(
        `UPDATE contract_assessment_milestones
            SET label = COALESCE($3, label),
                scheduled_date = COALESCE($4::DATE, scheduled_date),
                agreed_amount = COALESCE($5::NUMERIC(19,4), agreed_amount)
          WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $6 AND status = 'pending'`,
        [
          companyId,
          contractId,
          change.label ?? null,
          change.scheduledDate ?? null,
          nextAgreedStr,
          Number(change.assessmentNumber),
        ]
      );
    }
  }

  const sumRes = await tx.query<{ total: string }>(
    `SELECT COALESCE(SUM(agreed_amount), 0)::text AS total
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2`,
    [companyId, contractId]
  );
  const totalScheduled4 = parseDecimal4(sumRes.rows[0].total);
  const totalPrepaid4 = parseDecimal4(row.total_prepaid_amount);
  if (totalScheduled4 > totalPrepaid4) {
    throw new AccountingError(400, 'Assessment allocation exceeds the prepaid amount', 'ASSESSMENT_SUM_MISMATCH');
  }
  await tx.query(
    `UPDATE printing_contracts
        SET unallocated_amount = $3::NUMERIC(19,4)
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, formatDecimal4(totalPrepaid4 - totalScheduled4)]
  );

  await tx.query(
    `UPDATE contract_amendments
        SET status = 'effective',
            approved_by = $2,
            approved_at = NOW(),
            acceptance_id = $3,
            effective_at = NOW()
      WHERE company_id = $1 AND id = $4`,
    [companyId, actor.userId, Number(acceptance.rows[0].id), Number(amendment.id)]
  );

  await tx.query(
    `UPDATE approval_requests SET consumed_at = NOW()
      WHERE company_id = $1 AND id = $2 AND consumed_at IS NULL`,
    [companyId, Number(apr.id)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_AMENDMENT_APPROVED',
    tableName: 'contract_amendments',
    recordId: Number(amendment.id),
    oldValues: { status: amendment.status },
    newValues: { status: 'effective', version: amendment.version, acceptanceId: Number(acceptance.rows[0].id) },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function rejectContractAmendment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  amendmentId: number,
  reason: string
) {
  const amendmentRes = await tx.query<any>(
    `SELECT * FROM contract_amendments WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, amendmentId]
  );
  if (amendmentRes.rows.length === 0) {
    throw new AccountingError(404, 'Contract amendment not found', 'AMENDMENT_NOT_FOUND');
  }
  if (String(amendmentRes.rows[0].status) !== 'pending_acceptance') {
    throw new AccountingError(409, 'Amendment is not pending', 'AMENDMENT_NOT_PENDING');
  }

  await tx.query(
    `UPDATE contract_amendments SET status = 'rejected' WHERE company_id = $1 AND id = $2`,
    [companyId, amendmentId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_AMENDMENT_REJECTED',
    tableName: 'contract_amendments',
    recordId: amendmentId,
    newValues: { status: 'rejected', reason },
  });

  return { id: amendmentId, status: 'rejected' as const };
}

export async function listContractAmendments(tx: Transaction, companyId: number, contractId: number) {
  const res = await tx.query<any>(
    `SELECT id, contract_id, version, amendment_type, reason, old_values, new_values,
            status, requested_by, approved_by, approved_at, acceptance_id, effective_at, created_at
       FROM contract_amendments
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY version DESC`,
    [companyId, contractId]
  );
  return res.rows.map((row: any) => ({
    id: Number(row.id),
    contractId: Number(row.contract_id),
    version: Number(row.version),
    amendmentType: String(row.amendment_type),
    reason: String(row.reason),
    oldValues: row.old_values,
    newValue: row.new_values,
    status: String(row.status),
    requestedBy: Number(row.requested_by),
    approvedBy: row.approved_by != null ? Number(row.approved_by) : null,
    approvedAt: row.approved_at ?? null,
    acceptanceId: row.acceptance_id != null ? Number(row.acceptance_id) : null,
    effectiveAt: row.effective_at ?? null,
    createdAt: String(row.created_at),
  }));
}

export async function requestAssessmentChangeApproval(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: { reason: string; amount?: string | number; payload?: unknown }
) {
  const row = await loadContract(tx, companyId, contractId);
  if (!['active', 'suspended'].includes(row.status)) {
    throw new AccountingError(409, 'Contract is not active', 'CONTRACT_NOT_ACTIVE');
  }
  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'A reason is required', 'REASON_REQUIRED');
  }

  const payload = input.payload ?? { contractId, reason };
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const todayRes = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::TEXT AS today`);

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO approval_requests (
       company_id, action_type, entity_type, entity_id, amount, requested_by,
       status, payload_json, business_date, payload_hash
     ) VALUES ($1, 'contract_assessment_change', 'printing_contract', $2, $3, $4, 'pending', $5::jsonb, $6::DATE, $7)
     RETURNING id`,
    [
      companyId,
      contractId,
      formatDecimal4(parseDecimal4(input.amount ?? 0)),
      actor.userId,
      JSON.stringify(payload),
      todayRes.rows[0].today,
      payloadHash,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CONTRACT_ASSESSMENT_CHANGE_REQUESTED',
    tableName: 'approval_requests',
    recordId: Number(ins.rows[0].id),
    newValues: { contractId, reason, amount: formatDecimal4(parseDecimal4(input.amount ?? 0)) },
  });

  return { id: Number(ins.rows[0].id), status: 'pending' as const };
}

async function consumeAssessmentChangeApproval(
  tx: Transaction,
  companyId: number,
  contractId: number
): Promise<void> {
  const res = await tx.query<{ id: number }>(
    `SELECT id FROM approval_requests
      WHERE company_id = $1 AND action_type = 'contract_assessment_change'
        AND entity_type = 'printing_contract' AND entity_id = $2
        AND status = 'approved' AND consumed_at IS NULL
      ORDER BY decided_at DESC
      LIMIT 1
      FOR UPDATE`,
    [companyId, contractId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(
      409,
      'An approved assessment-change request is required',
      'ASSESSMENT_CHANGE_APPROVAL_REQUIRED'
    );
  }
  await tx.query(
    `UPDATE approval_requests SET consumed_at = NOW()
      WHERE company_id = $1 AND id = $2 AND consumed_at IS NULL`,
    [companyId, Number(res.rows[0].id)]
  );
}

async function assertAssessmentChangeApproval(
  tx: Transaction,
  companyId: number,
  contractId: number,
  status: string
): Promise<void> {
  if (!['draft', 'active'].includes(status)) {
    throw new AccountingError(409, 'Only draft or active contracts can change assessments', 'CONTRACT_NOT_ACTIVE');
  }
  if (status !== 'draft') {
    await consumeAssessmentChangeApproval(tx, companyId, contractId);
  }
}

export async function setPrintingContractStatus(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  action: 'activate' | 'cancel',
  reason?: string | null,
  options?: {
    settlementMode?: 'refund' | 'forfeit';
    refundBankAccountId?: number | null;
    createRefundRequest?: boolean;
  },
  scope?: BranchAccessScope
) {
  if (action === 'activate') {
    return activatePrintingContract(tx, companyId, actor, contractId, scope);
  }
  return cancelPrintingContract(
    tx,
    companyId,
    actor,
    contractId,
    {
      reason: reason ?? '',
      settlementMode: options?.settlementMode ?? null,
      refundBankAccountId: options?.refundBankAccountId ?? null,
      createRefundRequest: Boolean(options?.createRefundRequest),
    },
    scope
  );
}

export async function renewPrintingContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input?: {
    title?: string;
    academicYear?: string;
    startDate?: string;
    endDate?: string;
    depositAmount?: string | number;
    depositBankAccountId?: number;
    assessments?: ContractAssessmentInput[];
    idempotencyKey?: string | null;
  }
) {
  const row = await loadContract(tx, companyId, contractId);

  // A renewal is a genuinely new agreement: it requires a real new deposit and
  // never inherits the old dates or amounts (G-05 residual).
  if (row.status !== 'completed' && row.status !== 'credit_balance' && row.status !== 'active') {
    throw new AccountingError(409, 'This contract cannot be renewed in its current state', 'CONTRACT_NOT_RENEWABLE');
  }
  const depositAmount = parseDecimal4(input?.depositAmount ?? 0);
  if (depositAmount <= 0n) {
    throw new AccountingError(400, 'A deposit amount greater than zero is required to renew', 'DEPOSIT_AMOUNT_REQUIRED');
  }
  const resolvedRenewAcct = await resolveEligibleFinancialAccount(
    tx,
    companyId,
    input?.depositBankAccountId ?? row.deposit_bank_account_id,
    {
      allowUndeposited: false,
      allowCreditCard: false,
      fieldLabel: 'Renewal deposit account',
      errorCode: 'INVALID_BANK_ACCOUNT',
    }
  );
  const depositBankAccountId = resolvedRenewAcct.id;

  const startDate = assertIsoDate(input?.startDate ?? row.start_date, 'startDate');
  const endDate = assertIsoDate(input?.endDate ?? row.end_date, 'endDate');
  if (endDate < startDate) {
    throw new AccountingError(400, 'endDate cannot be earlier than startDate', 'INVALID_DATE_RANGE');
  }

  const assessments = input?.assessments ?? (await loadMilestones(tx, companyId, contractId)).map(m => ({
    assessmentNumber: Number(m.assessment_number),
    label: m.label,
    scheduledDate: m.scheduled_date,
    agreedAmount: m.agreed_amount,
    rawPaperItemId: m.raw_paper_item_id,
    rawTonerItemId: m.raw_toner_item_id,
    estimatedSheets: m.estimated_sheets,
    estimatedImpressions: m.estimated_impressions,
    paperCost: m.paper_cost,
    tonerCost: m.toner_cost,
  }));

  return createPrintingContract(tx, companyId, actor, {
    schoolCustomerId: row.school_customer_id,
    title: input?.title ?? `${row.title} (renewal)`,
    academicYear: input?.academicYear ?? row.academic_year,
    startDate,
    endDate,
    totalPrepaidAmount: formatDecimal4(depositAmount),
    totalAssessments: assessments.length,
    depositBankAccountId,
    notes: row.notes,
    renewalOfContractId: contractId,
    idempotencyKey: input?.idempotencyKey ?? null,
    assessments,
  });
}

/** Tops up an active contract retainer from Customer Advances (or legacy wallet for historical contracts). */
export async function topUpContract(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: {
    amount: string | number;
    advanceId?: number;
    sourceDocType?: string | null;
    sourceDocId?: number | null;
    bankAccountId?: number;
    depositDate?: string;
    idempotencyKey?: string | null;
    notes?: string | null;
  },
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');
  if (row.status !== 'active') {
    throw new AccountingError(409, 'Only active contracts can be topped up', 'CONTRACT_NOT_ACTIVE');
  }

  const fundingSource = row.funding_source || 'customer_advance';
  if (fundingSource !== 'legacy_wallet' || input.advanceId) {
    if (!input.advanceId) {
      throw new AccountingError(
        400,
        'An eligible Customer Advance receipt (advanceId) is required to top up a printing contract',
        'ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING'
      );
    }
    const alloc = await allocateCustomerAdvanceToContract(
      tx,
      companyId,
      actor,
      {
        advanceId: Number(input.advanceId),
        contractId,
        amount: input.amount,
        purpose: 'topup',
        sourceDocType: (input.sourceDocType as AdvanceSourceType | null | undefined) ?? null,
        sourceDocId: input.sourceDocId ?? null,
        reason: input.notes ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      },
      scope
    );
    return {
      contractId,
      amount: alloc.amount,
      walletTransactionId: null as number | null,
      allocationId: alloc.allocationId,
      journalTransactionId: alloc.journalTransactionId,
      idempotentReplay: Boolean(alloc.idempotentReplay),
    };
  }

  const amount = parseDecimal4(input.amount);
  if (amount <= 0n) {
    throw new AccountingError(400, 'Top-up amount must be greater than zero', 'INVALID_AMOUNT');
  }

  const resolvedTopUpAcct = await resolveEligibleFinancialAccount(tx, companyId, Number(input.bankAccountId), {
    allowUndeposited: false,
    allowCreditCard: false,
    fieldLabel: 'Top-up deposit account',
    errorCode: 'INVALID_BANK_ACCOUNT',
  });
  const bankAccountId = resolvedTopUpAcct.id;

  const depositDate = assertIsoDate(input.depositDate || new Date().toISOString().slice(0, 10), 'depositDate');

  const claim = await claimPrintingIdempotency(
    tx,
    companyId,
    'printing_contract_topup',
    input.idempotencyKey,
    actor.userId,
    {
      contractId,
      amount: formatDecimal4(amount),
      bankAccountId,
      depositDate,
      notes: input.notes ?? null,
    }
  );
  if (claim.replay) return { ...claim.replay.body, idempotentReplay: true } as any;

  const idempotencyKey = String(input.idempotencyKey ?? '');

  // A top-up is real new money, so it enters through the wallet: the bank is
  // debited, the wallet liability credited, then the wallet funds the contract
  // retainer. Routing it this way keeps the contract wallet trail (G-27) complete
  // and keeps every kwacha traceable to a bank deposit.
  const deposit = await recordWalletDeposit(tx, companyId, actor, {
    customerId: Number(row.school_customer_id),
    amount: formatDecimal4(amount),
    bankAccountId,
    txnDate: depositDate,
    referenceNumber: row.contract_number,
    memo: input.notes ?? `Retainer top-up for ${row.contract_number}`,
    idempotencyKey: idempotencyKey ? `topup-deposit-${idempotencyKey}` : null,
  });

  const allocation = await allocateWalletFunds(tx, companyId, actor, {
    customerId: Number(row.school_customer_id),
    walletId: deposit.walletTransaction.walletId,
    contractId,
    amount: formatDecimal4(amount),
    idempotencyKey: idempotencyKey ? `topup-allocation-${idempotencyKey}` : null,
    allowDraft: false,
    increaseContractTotals: false,
    notes: `Contract retainer top-up: ${input.notes ?? row.contract_number}`,
  });

  await tx.query(
    `UPDATE printing_contracts
        SET total_prepaid_amount = total_prepaid_amount + $3::NUMERIC(19,4),
            remaining_balance = remaining_balance + $4::NUMERIC(19,4),
            unallocated_amount = unallocated_amount + $5::NUMERIC(19,4),
            allocated_amount = allocated_amount + $6::NUMERIC(19,4)
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      contractId,
      formatDecimal4(amount),
      formatDecimal4(amount),
      formatDecimal4(amount),
      formatDecimal4(amount),
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_TOPPED_UP',
    tableName: 'printing_contracts',
    recordId: contractId,
    newValues: {
      contractNumber: row.contract_number,
      amount: formatDecimal4(amount),
      bankAccountId,
      depositDate,
      walletTransactionId: deposit.walletTransaction.id,
      allocationId: allocation.allocationId,
      journalTransactionId: deposit.walletTransaction.journalTxnId,
    },
  });

  const result = {
    contractId,
    amount: formatDecimal4(amount),
    walletTransactionId: deposit.walletTransaction.id,
    allocationId: allocation.allocationId,
    journalTransactionId: deposit.walletTransaction.journalTxnId,
    idempotentReplay: false,
  };

  await completePrintingIdempotency(
    tx,
    companyId,
    'printing_contract_topup',
    input.idempotencyKey,
    201,
    result
  );

  return result;
}

export interface ContractAssessmentMutation {
  assessmentNumber: number;
  label?: string;
  scheduledDate?: string;
  agreedAmount?: string | number;
  rawPaperItemId?: number | null;
  rawTonerItemId?: number | null;
  estimatedSheets?: string | number | null;
  estimatedImpressions?: string | number | null;
  paperCost?: string | number | null;
  tonerCost?: string | number | null;
  examBatchNote?: string | null;
}

export async function addContractAssessment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: ContractAssessmentMutation
) {
  const row = await loadContract(tx, companyId, contractId, true);
  await assertAssessmentChangeApproval(tx, companyId, contractId, row.status);
  if (row.total_assessments >= 5) {
    throw new AccountingError(400, 'A contract cannot exceed 5 assessments', 'MAX_ASSESSMENTS');
  }

  const assessmentNumber = Number(input.assessmentNumber);
  if (!Number.isInteger(assessmentNumber) || assessmentNumber < 1 || assessmentNumber > 5) {
    throw new AccountingError(400, 'assessmentNumber must be between 1 and 5', 'INVALID_ASSESSMENT_NUMBER');
  }

  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3`,
    [companyId, contractId, assessmentNumber]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(409, `Assessment #${assessmentNumber} already exists`, 'ASSESSMENT_EXISTS');
  }

  const newAgreed = parseDecimal4(input.agreedAmount ?? 0);
  // Zero is legal for tracking-only milestones; negative is not.
  if (newAgreed < 0n) {
    throw new AccountingError(400, 'agreedAmount cannot be negative', 'INVALID_AMOUNT');
  }

  const scheduledDate = assertIsoDate(input.scheduledDate, 'scheduledDate');
  if (scheduledDate < row.start_date || scheduledDate > row.end_date) {
    throw new AccountingError(
      400,
      `scheduled date ${scheduledDate} is outside the contract window ${row.start_date}..${row.end_date}`,
      'ASSESSMENT_DATE_OUT_OF_RANGE'
    );
  }

  await tx.query(
    `INSERT INTO contract_assessment_milestones (
       company_id, contract_id, assessment_number, label, scheduled_date, agreed_amount,
       raw_paper_item_id, raw_toner_item_id, estimated_sheets, estimated_impressions,
       paper_cost, toner_cost, status
     ) VALUES ($1, $2, $3, $4, $5::DATE, $6::NUMERIC(19,4), $7, $8,
               $9::NUMERIC(19,6), $10::NUMERIC(19,6), $11::NUMERIC(19,4), $12::NUMERIC(19,4), 'pending')`,
    [
      companyId,
      contractId,
      assessmentNumber,
      String(input.label || `Assessment ${assessmentNumber}`),
      scheduledDate,
      formatDecimal4(newAgreed),
      input.rawPaperItemId != null ? Number(input.rawPaperItemId) : null,
      input.rawTonerItemId != null ? Number(input.rawTonerItemId) : null,
      formatDecimal4(parseDecimal4(input.estimatedSheets ?? 0)),
      formatDecimal4(parseDecimal4(input.estimatedImpressions ?? 0)),
      formatDecimal4(parseDecimal4(input.paperCost ?? 0)),
      formatDecimal4(parseDecimal4(input.tonerCost ?? 0)),
    ]
  );

  await tx.query(
    `UPDATE printing_contracts SET total_assessments = total_assessments + 1 WHERE company_id = $1 AND id = $2`,
    [companyId, contractId]
  );

  // Later reassessment may leave an explicit unallocated residual (D-2).
  const allocation = await assertAssessmentAllocation(tx, companyId, contractId, row.total_prepaid_amount, {
    exact: false,
  });
  const unallocated = allocation.prepaid - allocation.allocated;
  await tx.query(
    `UPDATE printing_contracts SET unallocated_amount = $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, formatDecimal4(unallocated)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CONTRACT_ASSESSMENT_ADDED',
    tableName: 'contract_assessment_milestones',
    recordId: contractId,
    newValues: {
      assessmentNumber,
      totalAssessments: row.total_assessments + 1,
      agreedAmount: formatDecimal4(newAgreed),
      unallocatedAmount: formatDecimal4(unallocated),
    },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function removeContractAssessment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  assessmentNumber: number
) {
  const row = await loadContract(tx, companyId, contractId, true);
  await assertAssessmentChangeApproval(tx, companyId, contractId, row.status);
  if (row.total_assessments <= 2) {
    throw new AccountingError(400, 'A contract must keep at least 2 assessments', 'MIN_ASSESSMENTS');
  }

  const ms = await tx.query<{ id: number; status: string }>(
    `SELECT id, status FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3`,
    [companyId, contractId, assessmentNumber]
  );
  if (ms.rows.length === 0) {
    throw new AccountingError(404, `Assessment #${assessmentNumber} not found`, 'ASSESSMENT_NOT_FOUND');
  }
  if (ms.rows[0].status !== 'pending') {
    throw new AccountingError(400, 'Only pending assessments can be removed', 'ASSESSMENT_NOT_PENDING');
  }

  await tx.query(
    `DELETE FROM contract_assessment_milestones WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3`,
    [companyId, contractId, assessmentNumber]
  );
  const remSumRes = await tx.query<{ total: string }>(
    `SELECT COALESCE(SUM(agreed_amount), 0)::text AS total
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2`,
    [companyId, contractId]
  );
  const nextUnalloc4 = parseDecimal4(row.total_prepaid_amount) - parseDecimal4(remSumRes.rows[0].total);
  await tx.query(
    `UPDATE printing_contracts
        SET total_assessments = total_assessments - 1,
            unallocated_amount = $3::NUMERIC(19,4)
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, formatDecimal4(nextUnalloc4 > 0n ? nextUnalloc4 : 0n)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CONTRACT_ASSESSMENT_REMOVED',
    tableName: 'contract_assessment_milestones',
    recordId: contractId,
    oldValues: { assessmentNumber },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function updateContractAssessment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  assessmentNumber: number,
  input: ContractAssessmentMutation
) {
  const row = await loadContract(tx, companyId, contractId, true);
  await assertAssessmentChangeApproval(tx, companyId, contractId, row.status);

  const ms = await tx.query<MilestoneRow>(
    `SELECT id, contract_id, assessment_number, label, scheduled_date::text AS scheduled_date,
            agreed_amount, raw_paper_item_id, raw_toner_item_id, estimated_sheets,
            estimated_impressions, paper_cost, toner_cost, total_cost, profit, status,
            completed_date::text AS completed_date, journal_txn_id, linked_invoice_id,
            linked_invoice_number, exam_batch_note
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3
      FOR UPDATE`,
    [companyId, contractId, assessmentNumber]
  );
  if (ms.rows.length === 0) {
    throw new AccountingError(404, `Assessment #${assessmentNumber} not found`, 'ASSESSMENT_NOT_FOUND');
  }
  const current = ms.rows[0];
  if (current.status !== 'pending') {
    throw new AccountingError(400, 'Completed assessments cannot be edited', 'ASSESSMENT_COMPLETED');
  }

  const label = input.label !== undefined ? String(input.label).trim() : current.label;
  if (!label) throw new AccountingError(400, 'Assessment label is required', 'LABEL_REQUIRED');
  const scheduledDate =
    input.scheduledDate !== undefined ? assertIsoDate(input.scheduledDate, 'scheduledDate') : current.scheduled_date;
  if (scheduledDate < row.start_date || scheduledDate > row.end_date) {
    throw new AccountingError(
      400,
      `scheduled date ${scheduledDate} is outside the contract window ${row.start_date}..${row.end_date}`,
      'ASSESSMENT_DATE_OUT_OF_RANGE'
    );
  }
  const agreedAmount = parseDecimal4(input.agreedAmount !== undefined ? input.agreedAmount : current.agreed_amount);
  if (agreedAmount < 0n) throw new AccountingError(400, 'agreedAmount cannot be negative', 'INVALID_AMOUNT');

  const oldAgreed = parseDecimal4(current.agreed_amount);
  const sumRes = await tx.query<{ total: string }>(
    `SELECT COALESCE(SUM(agreed_amount), 0)::text AS total
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2`,
    [companyId, contractId]
  );
  const projected = parseDecimal4(sumRes.rows[0].total) - oldAgreed + agreedAmount;
  if (projected > parseDecimal4(row.total_prepaid_amount)) {
    throw new AccountingError(
      400,
      'Assessment allocation exceeds the prepaid amount',
      'ASSESSMENT_SUM_MISMATCH'
    );
  }

  await tx.query(
    `UPDATE contract_assessment_milestones
        SET label = $1, scheduled_date = $2::DATE, agreed_amount = $3::NUMERIC(19,4),
            raw_paper_item_id = $4, raw_toner_item_id = $5,
            estimated_sheets = $6::NUMERIC(19,6), estimated_impressions = $7::NUMERIC(19,6),
            paper_cost = $8::NUMERIC(19,4), toner_cost = $9::NUMERIC(19,4)
      WHERE company_id = $10 AND id = $11`,
    [
      label,
      scheduledDate,
      formatDecimal4(agreedAmount),
      input.rawPaperItemId !== undefined ? (input.rawPaperItemId != null ? Number(input.rawPaperItemId) : null) : current.raw_paper_item_id,
      input.rawTonerItemId !== undefined ? (input.rawTonerItemId != null ? Number(input.rawTonerItemId) : null) : current.raw_toner_item_id,
      formatDecimal4(parseDecimal4(input.estimatedSheets !== undefined ? input.estimatedSheets ?? 0 : current.estimated_sheets)),
      formatDecimal4(parseDecimal4(input.estimatedImpressions !== undefined ? input.estimatedImpressions ?? 0 : current.estimated_impressions)),
      formatDecimal4(parseDecimal4(input.paperCost !== undefined ? input.paperCost ?? 0 : current.paper_cost)),
      formatDecimal4(parseDecimal4(input.tonerCost !== undefined ? input.tonerCost ?? 0 : current.toner_cost)),
      companyId,
      current.id,
    ]
  );

  await tx.query(
    `UPDATE printing_contracts
        SET unallocated_amount = $3::NUMERIC(19,4)
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, formatDecimal4(parseDecimal4(row.total_prepaid_amount) - projected)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CONTRACT_ASSESSMENT_UPDATED',
    tableName: 'contract_assessment_milestones',
    recordId: current.id,
    newValues: { assessmentNumber, label, scheduledDate, agreedAmount: formatDecimal4(agreedAmount) },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function completeContractAssessment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  assessmentNumber: number,
  options: {
    examBatchNote?: string | null;
    linkedInvoiceId?: number | null;
    actualPagesPerLearner?: number | null;
    actualSheetsPerLearner?: number | null;
    wastageSheets?: number | null;
    wastagePrintedPages?: number | null;
    copies?: number | null;
  } = {},
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');
  if (row.status !== 'active') {
    throw new AccountingError(400, 'Contract is not active', 'CONTRACT_NOT_ACTIVE');
  }

  const ms = await tx.query<{
    id: number;
    status: string;
    agreed_amount: string;
    raw_paper_item_id: number | null;
    raw_toner_item_id: number | null;
    learners_count: number | null;
    pages_per_learner: number | null;
    sheets_per_learner: number | null;
    estimated_sheets: string;
    estimated_impressions: string;
    paper_cost: string;
    toner_cost: string;
  }>(
    `SELECT id, status, agreed_amount,
            raw_paper_item_id, raw_toner_item_id,
            learners_count, pages_per_learner, sheets_per_learner,
            estimated_sheets::text, estimated_impressions::text,
            paper_cost::text, toner_cost::text
       FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3
      FOR UPDATE`,
    [companyId, contractId, assessmentNumber]
  );
  if (ms.rows.length === 0) {
    throw new AccountingError(404, `Assessment #${assessmentNumber} not found`, 'ASSESSMENT_NOT_FOUND');
  }
  if (ms.rows[0].status !== 'pending') {
    throw new AccountingError(409, `Assessment #${assessmentNumber} is already completed`, 'ASSESSMENT_COMPLETED');
  }

  const milestone = ms.rows[0];
  if (options.linkedInvoiceId != null) {
    await validateAndResolveContractInvoice(tx, companyId, row, Number(options.linkedInvoiceId), {
      kind: 'milestone',
      excludeMilestoneId: Number(milestone.id),
      scope,
    });
  }
  const agreed = parseDecimal4(milestone.agreed_amount);
  const remaining = parseDecimal4(row.remaining_balance);
  if (agreed > remaining) {
    throw new AccountingError(
      409,
      `Insufficient contract balance: assessment requires ${formatDecimal4(agreed)} but only ${formatDecimal4(remaining)} remains`,
      'INSUFFICIENT_CONTRACT_FUNDS'
    );
  }
  const deduction = agreed;

  const todayRes = await tx.query<{ today: string }>(`SELECT CURRENT_DATE::TEXT AS today`);
  const today = todayRes.rows[0].today;
  let journalTxnId: number | null = null;

  if (deduction > 0n) {
    const incomeAccountId = await resolveIncomeAccount(tx, companyId);
    const posted = await postJournalEntry(tx, companyId, actor, {
      txnDate: today,
      description: `Contract ${row.contract_number} — assessment #${assessmentNumber} revenue recognition`,
      memo: `Deduct prepaid retainer and recognize earned printing revenue (${row.contract_number})`,
      reference: row.contract_number,
      sourceType: 'printing_contract',
      sourceId: contractId,
      idempotencyKey: `contract-complete-${contractId}-${assessmentNumber}`,
      lines: [
        {
          accountId: Number(row.liability_account_id),
          debit: formatDecimal4(deduction),
          description: 'Deduct unearned contract revenue',
        },
        {
          accountId: incomeAccountId,
          credit: formatDecimal4(deduction),
          description: 'Recognize earned printing revenue',
        },
      ],
    });
    journalTxnId = posted.transaction.id;
  }

  const hasProductionActuals =
    options.actualPagesPerLearner != null ||
    options.actualSheetsPerLearner != null ||
    options.wastageSheets != null ||
    options.wastagePrintedPages != null;

  let actualPages: number | null = milestone.pages_per_learner != null ? Number(milestone.pages_per_learner) : null;
  let actualSheets: number | null = milestone.sheets_per_learner != null ? Number(milestone.sheets_per_learner) : null;
  let wasteSheets = 0;
  let wastePages = 0;
  let totalPaperSheets = Number(milestone.estimated_sheets || 0);
  let totalTonerPages = Number(milestone.estimated_impressions || 0);
  let actualPaperCost4 = parseDecimal4(milestone.paper_cost ?? 0);
  let actualTonerCost4 = parseDecimal4(milestone.toner_cost ?? 0);
  const completionReceiptNumber = formatCompletionReceiptNumber(row.contract_number, assessmentNumber);

  if (hasProductionActuals) {
    actualPages = Math.trunc(Number(options.actualPagesPerLearner ?? milestone.pages_per_learner ?? 0));
    actualSheets = Math.trunc(Number(options.actualSheetsPerLearner ?? milestone.sheets_per_learner ?? 0));
    if (!Number.isInteger(actualPages) || actualPages < 1) {
      throw new AccountingError(400, 'actualPagesPerLearner must be an integer >= 1', 'INVALID_ACTUAL_PAGES');
    }
    if (!Number.isInteger(actualSheets) || actualSheets < 1) {
      throw new AccountingError(400, 'actualSheetsPerLearner must be an integer >= 1', 'INVALID_ACTUAL_SHEETS');
    }
    wasteSheets = options.wastageSheets != null ? Math.trunc(Number(options.wastageSheets)) : 0;
    wastePages = options.wastagePrintedPages != null ? Math.trunc(Number(options.wastagePrintedPages)) : 0;
    if (!Number.isInteger(wasteSheets) || wasteSheets < 0 || !Number.isInteger(wastePages) || wastePages < 0) {
      throw new AccountingError(400, 'Wastage sheets and pages must be non-negative integers', 'INVALID_WASTAGE');
    }

    const copies =
      options.copies != null && Number.isFinite(Number(options.copies)) && Number(options.copies) > 0
        ? Math.trunc(Number(options.copies))
        : Number(milestone.learners_count || 0) > 0
          ? Number(milestone.learners_count)
          : Number(row.expected_candidates || 0) > 0
            ? Number(row.expected_candidates)
            : 1;

    const goodSheets = copies * actualSheets;
    totalPaperSheets = goodSheets + wasteSheets;
    const goodPages = copies * actualPages;
    totalTonerPages = goodPages + wastePages;

    const ctx = await resolveWorkflowAccounts(tx, companyId, actor);
    const creditByAssetAcct = new Map<number, bigint>();
    let totalGoodCost4 = 0n;
    let totalWasteCost4 = 0n;

    const consumeInventory = async (
      itemId: number | null,
      totalQty: number,
      wasteQty: number,
      roleLabel: string
    ): Promise<bigint> => {
      if (!itemId || totalQty <= 0) return 0n;
      const itemRes = await tx.query<{
        id: number;
        name: string;
        on_hand: string;
        reserved_qty: string | null;
        asset_account_id: number | null;
      }>(
        `SELECT id, name, on_hand::text, reserved_qty::text, asset_account_id
           FROM inventory_items
          WHERE company_id = $1 AND id = $2
          FOR UPDATE`,
        [companyId, itemId]
      );
      if (itemRes.rows.length === 0) {
        throw new AccountingError(404, `${roleLabel} inventory item not found`, 'INVENTORY_ITEM_NOT_FOUND');
      }
      const item = itemRes.rows[0];
      const qty6 = parseDecimal6(totalQty);
      const onHand6 = parseDecimal6(item.on_hand);
      const reserved6 = parseDecimal6(item.reserved_qty ?? 0);
      if (onHand6 < qty6 || onHand6 - reserved6 < qty6) {
        throw new AccountingError(
          409,
          `Insufficient stock for "${item.name}" (available: ${formatDecimal6(onHand6 - reserved6)}, required: ${formatDecimal6(qty6)})`,
          'INSUFFICIENT_STOCK'
        );
      }

      const fifoIssue = await allocateFifoForIssue(tx, companyId, actor, {
        itemId: Number(item.id),
        quantityBase: formatDecimal6(qty6),
        sourceType: 'contract_assessment',
        sourceId: milestone.id,
      });
      const usageUnitCost6 = parseDecimal6(fifoIssue.unitCostBase);
      const issueCost4 = parseDecimal4(fifoIssue.totalCost);
      const nextOnHand6 = onHand6 - qty6;

      await tx.query(
        `UPDATE inventory_items
            SET on_hand = $3::NUMERIC(19,6)
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(item.id), formatDecimal6(nextOnHand6)]
      );

      await tx.query(
        `INSERT INTO inventory_movements (
           company_id, item_id, movement_type, quantity_delta, unit_cost,
           balance_qty, balance_avg_cost, source_type, source_id
         ) VALUES ($1, $2, 'production_consume', $3::NUMERIC(19,6), $4::NUMERIC(19,6), $5::NUMERIC(19,6), $6::NUMERIC(19,6), 'contract_assessment', $7)`,
        [
          companyId,
          Number(item.id),
          formatDecimal6(-qty6),
          formatDecimal6(usageUnitCost6),
          formatDecimal6(nextOnHand6),
          formatDecimal6(usageUnitCost6),
          milestone.id,
        ]
      );

      if (issueCost4 > 0n) {
        const assetAcct = Number(item.asset_account_id) || ctx.inventory1200;
        creditByAssetAcct.set(assetAcct, (creditByAssetAcct.get(assetAcct) ?? 0n) + issueCost4);
        const itemWasteCost4 =
          wasteQty > 0 && totalQty > 0
            ? divRoundBigInt(issueCost4 * BigInt(wasteQty), BigInt(totalQty), ctx.roundingMode)
            : 0n;
        const clampedWasteCost4 = itemWasteCost4 > issueCost4 ? issueCost4 : itemWasteCost4;
        totalWasteCost4 += clampedWasteCost4;
        totalGoodCost4 += issueCost4 - clampedWasteCost4;
      }
      return issueCost4;
    };

    if (milestone.raw_paper_item_id && totalPaperSheets > 0) {
      actualPaperCost4 = await consumeInventory(
        Number(milestone.raw_paper_item_id),
        totalPaperSheets,
        wasteSheets,
        'Paper'
      );
    }
    if (milestone.raw_toner_item_id && totalTonerPages > 0) {
      actualTonerCost4 = await consumeInventory(
        Number(milestone.raw_toner_item_id),
        totalTonerPages,
        wastePages,
        'Toner'
      );
    }

    const totalMaterialCost4 = totalGoodCost4 + totalWasteCost4;
    if (totalMaterialCost4 > 0n && creditByAssetAcct.size > 0) {
      const matLines: Array<{ accountId: number; debit?: string; credit?: string; description: string }> = [];
      if (totalGoodCost4 > 0n) {
        matLines.push({
          accountId: ctx.cogs5000,
          debit: formatDecimal4(totalGoodCost4),
          description: `Contract ${row.contract_number} assessment #${assessmentNumber} production materials`,
        });
      }
      if (totalWasteCost4 > 0n) {
        matLines.push({
          accountId: ctx.spoilageVariance5100,
          debit: formatDecimal4(totalWasteCost4),
          description: `Contract ${row.contract_number} assessment #${assessmentNumber} production wastage`,
        });
      }
      for (const [assetAcct, creditAmt] of creditByAssetAcct.entries()) {
        if (creditAmt <= 0n) continue;
        matLines.push({
          accountId: assetAcct,
          credit: formatDecimal4(creditAmt),
          description: `Consume raw materials for ${row.contract_number} #${assessmentNumber}`,
        });
      }
      await postJournalEntry(tx, companyId, actor, {
        txnDate: today,
        description: `Contract ${row.contract_number} — assessment #${assessmentNumber} material consumption`,
        memo: `Inventory FIFO deduction (${totalPaperSheets} sh, ${totalTonerPages} pp, waste ${wasteSheets} sh / ${wastePages} pp)`,
        reference: completionReceiptNumber,
        sourceType: 'printing_contract',
        sourceId: contractId,
        idempotencyKey: `contract-complete-mat-${contractId}-${assessmentNumber}`,
        lines: matLines,
      });
    }
  }

  const nextRemaining = remaining - deduction;
  const nextCompleted = Number(row.completed_assessments) + 1;
  const allDone = nextCompleted >= Number(row.total_assessments);
  // Every milestone is complete but cash remains: the contract enters the
  // explicit credit-balance state and the operator must refund or renew (D-2).
  const creditBalance = allDone && nextRemaining > 0n;
  const nextStatus = allDone ? (creditBalance ? 'active' : 'completed') : 'active';

  // Completion (active → completed) is a lifecycle transition; the matrix is the
  // authority on who may perform it. A credit-balance hold stays `active` and is
  // not a transition.
  if (nextStatus !== row.status) {
    assertTransition(
      row.status as PrintingContractStatus,
      'COMPLETE',
      nextStatus as PrintingContractStatus,
      actor.role
    );
  }

  await tx.query(
    `UPDATE contract_assessment_milestones
        SET status = 'completed', completed_date = $1::DATE,
            completed_at = NOW(), completed_by = $6,
            receipt_issued_at = COALESCE(receipt_issued_at, NOW()),
            financial_txn_date = $17::DATE,
            exam_batch_note = $2, journal_txn_id = $3, linked_invoice_id = $4,
            actual_pages_per_learner = $8,
            actual_sheets_per_learner = $9,
            waste_sheets = $10::NUMERIC(19,6),
            waste_pages = $11::NUMERIC(19,6),
            estimated_sheets = $12::NUMERIC(19,6),
            estimated_impressions = $13::NUMERIC(19,6),
            paper_cost = $14::NUMERIC(19,4),
            toner_cost = $15::NUMERIC(19,4),
            completion_receipt_number = $16
      WHERE company_id = $5 AND id = $7`,
    [
      today,
      options.examBatchNote ?? `Assessment #${assessmentNumber} production completed (${completionReceiptNumber})`,
      journalTxnId,
      options.linkedInvoiceId != null ? Number(options.linkedInvoiceId) : null,
      companyId,
      actor.userId,
      milestone.id,
      actualPages,
      actualSheets,
      formatDecimal6(parseDecimal6(wasteSheets)),
      formatDecimal6(parseDecimal6(wastePages)),
      formatDecimal6(parseDecimal6(totalPaperSheets)),
      formatDecimal6(parseDecimal6(totalTonerPages)),
      formatDecimal4(actualPaperCost4),
      formatDecimal4(actualTonerCost4),
      completionReceiptNumber,
      today,
    ]
  );

  await tx.query(
    `UPDATE printing_contracts
        SET remaining_balance = $1::NUMERIC(19,4),
            completed_assessments = $2,
            status = $3::VARCHAR(20),
            credit_balance = $7,
            completed_at = CASE WHEN $3::VARCHAR(20) = 'completed' THEN NOW() ELSE completed_at END,
            completed_by = CASE WHEN $3::VARCHAR(20) = 'completed' THEN $6::BIGINT ELSE completed_by END
      WHERE company_id = $4 AND id = $5`,
    [
      formatDecimal4(nextRemaining),
      nextCompleted,
      nextStatus,
      companyId,
      contractId,
      actor.userId,
      creditBalance,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CONTRACT_ASSESSMENT_COMPLETED',
    tableName: 'contract_assessment_milestones',
    recordId: milestone.id,
    oldValues: { assessmentNumber, status: 'pending' },
    newValues: {
      status: 'completed',
      completionReceiptNumber,
      deduction: formatDecimal4(deduction),
      remainingBalance: formatDecimal4(nextRemaining),
      completedAssessments: nextCompleted,
      journalTransactionId: journalTxnId,
      actualPagesPerLearner: actualPages,
      actualSheetsPerLearner: actualSheets,
      wasteSheets,
      wastePages,
      creditBalance: creditBalance ? formatDecimal4(nextRemaining) : null,
    },
  });

  return getPrintingContract(tx, companyId, contractId);
}

function formatDateInTimeZone(isoTimestamp: string | null | undefined, timeZone: string): string {
  const raw = String(isoTimestamp || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw.slice(0, 10);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Africa/Blantyre',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(parsed);
  } catch {
    return parsed.toISOString().slice(0, 10);
  }
}

export async function getContractCompletionReceiptPayload(
  tx: Transaction,
  companyId: number,
  params: { contractId?: number; assessmentNumber?: number; milestoneId?: number }
) {
  let resolvedContractId = params.contractId != null ? Number(params.contractId) : null;
  if (params.milestoneId != null && !resolvedContractId) {
    const mLookup = await tx.query<{ contract_id: number }>(
      `SELECT contract_id FROM contract_assessment_milestones WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(params.milestoneId)]
    );
    if (mLookup.rows.length === 0) {
      throw new AccountingError(404, 'Assessment completion milestone not found', 'ASSESSMENT_NOT_FOUND');
    }
    resolvedContractId = Number(mLookup.rows[0].contract_id);
  }
  if (!resolvedContractId) {
    throw new AccountingError(400, 'contractId or milestoneId is required', 'INVALID_CONTRACT_ID');
  }

  const cRes = await tx.query<any>(
    `SELECT pc.id, pc.contract_number, pc.title, pc.academic_year,
            pc.start_date::text AS start_date, pc.end_date::text AS end_date,
            pc.total_prepaid_amount::text AS total_prepaid_amount,
            pc.remaining_balance::text AS remaining_balance,
            pc.total_assessments, pc.completed_assessments,
            pc.unallocated_amount::text AS unallocated_amount,
            pc.allocated_amount::text AS allocated_amount,
            pc.status, pc.school_customer_id, pc.branch_id,
            pc.expected_candidates, pc.pricing_model, pc.charge_per_candidate::text AS charge_per_candidate,
            pc.print_sides,
            comp.name AS company_name, comp.base_currency, comp.currency_symbol,
            COALESCE(comp.timezone, 'Africa/Blantyre') AS company_timezone,
            c.company_name AS customer_name, c.email AS customer_email,
            c.phone AS customer_phone, c.billing_address AS customer_address,
            c.customer_code, c.account_role, c.department_code,
            p.company_name AS parent_school_name, p.billing_address AS parent_billing_address,
            p.phone AS parent_phone,
            cb.branch_name, cb.branch_code, cb.address AS branch_address, cb.phone AS branch_phone
       FROM printing_contracts pc
       JOIN companies comp ON comp.id = pc.company_id
       JOIN customers c ON c.company_id = pc.company_id AND c.id = pc.school_customer_id
       LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customer_branches cb ON cb.company_id = pc.company_id AND cb.id = pc.branch_id
      WHERE pc.company_id = $1 AND pc.id = $2
      LIMIT 1`,
    [companyId, resolvedContractId]
  );
  if (cRes.rows.length === 0) {
    throw new AccountingError(404, 'Printing contract not found in active company', 'CONTRACT_NOT_FOUND');
  }
  const ctr = cRes.rows[0];
  const companyTimezone = String(ctr.company_timezone || 'Africa/Blantyre');
  const currency = String(ctr.currency_symbol || ctr.base_currency || 'K');
  const currencyCode = String(ctr.base_currency || 'ZMW');

  const mRes = await tx.query<any>(
    `SELECT m.id, m.contract_id, m.assessment_number, m.label,
            m.scheduled_date::text AS scheduled_date,
            m.completed_date::text AS completed_date,
            m.completed_at::text AS completed_at,
            m.receipt_issued_at::text AS receipt_issued_at,
            m.financial_txn_date::text AS financial_txn_date,
            m.agreed_amount::text AS agreed_amount,
            m.learners_count, m.pages_per_learner, m.sheets_per_learner,
            m.actual_pages_per_learner, m.actual_sheets_per_learner,
            m.waste_sheets::text AS waste_sheets,
            m.waste_pages::text AS waste_pages,
            m.estimated_sheets::text AS estimated_sheets,
            m.estimated_impressions::text AS estimated_impressions,
            m.completion_receipt_number,
            m.status, m.journal_txn_id, m.exam_batch_note,
            jt.entry_number AS journal_entry_number,
            jt.txn_date::text AS journal_txn_date
       FROM contract_assessment_milestones m
       LEFT JOIN journal_transactions jt ON jt.company_id = m.company_id AND jt.id = m.journal_txn_id
      WHERE m.company_id = $1 AND m.contract_id = $2
      ORDER BY m.assessment_number ASC`,
    [companyId, resolvedContractId]
  );

  const target =
    params.milestoneId != null
      ? mRes.rows.find(m => Number(m.id) === Number(params.milestoneId))
      : mRes.rows.find(m => Number(m.assessment_number) === Number(params.assessmentNumber));

  if (!target) {
    throw new AccountingError(
      404,
      `Assessment #${params.assessmentNumber ?? params.milestoneId} not found on contract ${ctr.contract_number}`,
      'ASSESSMENT_NOT_FOUND'
    );
  }

  const receiptNumber =
    target.completion_receipt_number && String(target.completion_receipt_number).trim()
      ? String(target.completion_receipt_number).trim()
      : formatCompletionReceiptNumber(ctr.contract_number, Number(target.assessment_number));

  const contractStatusKey = String(ctr.status || 'active').trim().toLowerCase();
  const assessmentStatusKey = String(target.status || 'pending').trim().toLowerCase();
  const receiptStatus: 'issued' | 'pending' | 'cancelled' | 'voided' =
    contractStatusKey === 'voided'
      ? 'voided'
      : contractStatusKey === 'cancelled'
        ? 'cancelled'
        : assessmentStatusKey === 'completed'
          ? 'issued'
          : 'pending';
  const effectiveStatus =
    receiptStatus === 'voided' || receiptStatus === 'cancelled'
      ? receiptStatus
      : assessmentStatusKey;

  const isTargetCompleted = assessmentStatusKey === 'completed';
  const targetCompDate = target.completed_date ? String(target.completed_date).slice(0, 10) : '';
  const targetCompAt = target.completed_at ? String(target.completed_at) : '';
  const targetSeq = Number(target.assessment_number);

  const isCompletedBeforeTarget = (sib: any): boolean => {
    if (Number(sib.id) === Number(target.id)) return false;
    if (String(sib.status || '').toLowerCase() !== 'completed') return false;
    if (!isTargetCompleted) return true;
    const sibDate = sib.completed_date ? String(sib.completed_date).slice(0, 10) : '';
    const sibAt = sib.completed_at ? String(sib.completed_at) : '';
    if (sibDate && targetCompDate) {
      if (sibDate < targetCompDate) return true;
      if (sibDate > targetCompDate) return false;
      if (sibAt && targetCompAt && sibAt !== targetCompAt) {
        return sibAt < targetCompAt;
      }
      return Number(sib.assessment_number) < targetSeq;
    }
    return Number(sib.assessment_number) < targetSeq;
  };

  let previousConsumption4 = 0n;
  let reservedAsOfReceipt4 = 0n;
  let completedAsOfReceipt = isTargetCompleted ? 1 : 0;

  for (const sib of mRes.rows) {
    const amt4 = parseDecimal4(sib.agreed_amount ?? 0);
    const sibStatus = String(sib.status || '').toLowerCase();
    if (isCompletedBeforeTarget(sib)) {
      previousConsumption4 += amt4;
      completedAsOfReceipt += 1;
    } else if (Number(sib.id) !== Number(target.id) && sibStatus !== 'cancelled' && sibStatus !== 'voided') {
      reservedAsOfReceipt4 += amt4;
    }
  }

  const contractValue4 = parseDecimal4(ctr.total_prepaid_amount ?? 0);
  const currentAssessmentCharge4 = parseDecimal4(target.agreed_amount ?? 0);
  const cumulativeConsumption4 = isTargetCompleted
    ? previousConsumption4 + currentAssessmentCharge4
    : previousConsumption4;
  const remainingContractBalance4 = contractValue4 - cumulativeConsumption4;
  const unallocatedFunds4 =
    remainingContractBalance4 > reservedAsOfReceipt4
      ? remainingContractBalance4 - reservedAsOfReceipt4
      : 0n;

  const balanceReconciled =
    (isTargetCompleted
      ? previousConsumption4 + currentAssessmentCharge4 === cumulativeConsumption4
      : previousConsumption4 === cumulativeConsumption4) &&
    contractValue4 - cumulativeConsumption4 === remainingContractBalance4;

  // Wallet lookup: distinguish missing wallet from zero balance (never fabricate 0)
  const walletRes = await tx.query<{ id: number; balance: string }>(
    `SELECT id, balance::text
       FROM customer_wallets
      WHERE company_id = $1 AND customer_id = $2
      ORDER BY id ASC
      LIMIT 1`,
    [companyId, Number(ctr.school_customer_id)]
  );
  const walletBalanceAvailable = walletRes.rows.length > 0;
  const walletBalanceAfter = walletBalanceAvailable
    ? toMoneyNumber(parseDecimal4(walletRes.rows[0].balance))
    : null;

  const walletTxnRes = await tx.query<{
    wallet_number: string;
    txn_type: string;
    direction: string;
  }>(
    `SELECT wt.wallet_number, wt.txn_type, wt.direction
       FROM customer_wallet_transactions wt
       LEFT JOIN customer_wallet_allocations wa
         ON wa.company_id = wt.company_id AND wa.id = wt.allocation_id
      WHERE wt.company_id = $1
        AND ((wt.reference_type = 'contract' AND wt.reference_id = $2) OR wa.contract_id = $2)
      ORDER BY wt.id DESC
      LIMIT 1`,
    [companyId, resolvedContractId]
  );
  const walletTransactionId = walletTxnRes.rows[0]?.wallet_number
    ? String(walletTxnRes.rows[0].wallet_number)
    : '';
  const ledgerEntryId = target.journal_entry_number
    ? String(target.journal_entry_number)
    : '';

  const fundingSource =
    walletTxnRes.rows.length > 0
      ? 'Customer Wallet Allocation -> Prepaid Contract Retainer'
      : 'Prepaid Contract Retainer';

  const scheduledDate = target.scheduled_date ? String(target.scheduled_date).slice(0, 10) : '';
  const actualCompletionDate = targetCompDate;
  const financialTransactionDate =
    (target.financial_txn_date ? String(target.financial_txn_date).slice(0, 10) : '') ||
    (target.journal_txn_date ? String(target.journal_txn_date).slice(0, 10) : '') ||
    actualCompletionDate;
  const rawSealIso = target.receipt_issued_at || target.completed_at || null;
  const sealedAt = rawSealIso ? String(rawSealIso) : null;
  const receiptIssuanceDate =
    (sealedAt ? formatDateInTimeZone(sealedAt, companyTimezone) : '') ||
    actualCompletionDate ||
    financialTransactionDate ||
    scheduledDate ||
    String(ctr.start_date || '').slice(0, 10);

  const learnersCount =
    target.learners_count != null
      ? Number(target.learners_count)
      : ctr.expected_candidates != null
        ? Number(ctr.expected_candidates)
        : null;
  const actualPagesPerLearner =
    target.actual_pages_per_learner != null
      ? Number(target.actual_pages_per_learner)
      : target.pages_per_learner != null
        ? Number(target.pages_per_learner)
        : null;
  const actualSheetsPerLearner =
    target.actual_sheets_per_learner != null
      ? Number(target.actual_sheets_per_learner)
      : target.sheets_per_learner != null
        ? Number(target.sheets_per_learner)
        : null;
  const wasteSheets4 = parseDecimal4(target.waste_sheets ?? 0);
  const wastePages4 = parseDecimal4(target.waste_pages ?? 0);
  const wasteSheets = Math.max(0, Math.round(toMoneyNumber(wasteSheets4)));
  const wastePages = Math.max(0, Math.round(toMoneyNumber(wastePages4)));
  const goodSheets =
    learnersCount && actualSheetsPerLearner ? learnersCount * actualSheetsPerLearner : 0;
  const goodPages =
    learnersCount && actualPagesPerLearner ? learnersCount * actualPagesPerLearner : 0;

  const productionDescription = [
    learnersCount ? `${learnersCount.toLocaleString()} learners` : null,
    actualPagesPerLearner ? `${actualPagesPerLearner} pages per copy` : null,
    actualSheetsPerLearner ? `${actualSheetsPerLearner} sheets per copy` : null,
    ctr.print_sides ? String(ctr.print_sides) : null,
    `Wastage: ${wasteSheets} sheets (${wastePages} pages)`,
  ]
    .filter(Boolean)
    .join(' · ');

  const pricingBasis =
    String(ctr.pricing_model || '').toLowerCase() === 'per_candidate' && ctr.charge_per_candidate != null
      ? `Per learner (${learnersCount != null ? `${learnersCount.toLocaleString()} learners` : 'candidate rate'})`
      : 'Agreed contract schedule';

  const contentHash = computeCompletionReceiptCanonicalHash({
    milestoneId: Number(target.id),
    receiptNumber,
    contractNumber: String(ctr.contract_number),
    academicYear: String(ctr.academic_year || ''),
    schoolCustomerId: Number(ctr.school_customer_id),
    assessmentNumber: targetSeq,
    assessmentLabel: String(target.label || ''),
    status: effectiveStatus,
    completedDate: actualCompletionDate,
    financialTransactionDate,
    learnersCount,
    actualPagesPerLearner,
    actualSheetsPerLearner,
    wasteSheets4: formatDecimal4(wasteSheets4),
    wastePages4: formatDecimal4(wastePages4),
    contractValue4: formatDecimal4(contractValue4),
    previousConsumption4: formatDecimal4(previousConsumption4),
    currentAssessmentCharge4: formatDecimal4(currentAssessmentCharge4),
    cumulativeConsumption4: formatDecimal4(cumulativeConsumption4),
    remainingContractBalance4: formatDecimal4(remainingContractBalance4),
    ledgerEntryRef: ledgerEntryId,
    walletTxnRef: walletTransactionId,
  });

  const totalAssessments = Number(ctr.total_assessments || mRes.rows.length || 1);
  const isDept = ctr.account_role === 'department' || ctr.account_role === 'legacy_sub';

  return {
    milestoneId: Number(target.id),
    contractId: resolvedContractId,
    schoolCustomerId: Number(ctr.school_customer_id),
    receiptNumber,
    contractNumber: String(ctr.contract_number),
    contractTitle: String(ctr.title || ''),
    date: receiptIssuanceDate,
    scheduledDate,
    actualCompletionDate,
    financialTransactionDate,
    receiptIssuanceDate,
    sealedAt,
    timezone: companyTimezone,
    version: 1,
    status: effectiveStatus,
    contractStatus: contractStatusKey,
    assessmentStatus: assessmentStatusKey,
    receiptStatus,
    customerName: String(ctr.customer_name || ''),
    schoolName: String(ctr.customer_name || ''),
    customerAddress: String(ctr.customer_address || ''),
    customerPhone: String(ctr.customer_phone || ''),
    customerEmail: String(ctr.customer_email || ''),
    customerCode: ctr.customer_code || undefined,
    accountRole: ctr.account_role || undefined,
    departmentName: isDept ? String(ctr.customer_name || '') : undefined,
    departmentCode: ctr.department_code || undefined,
    parentSchoolName: ctr.parent_school_name || undefined,
    parentAddress: ctr.parent_billing_address || undefined,
    parentPhone: ctr.parent_phone || undefined,
    branchId: ctr.branch_id != null ? Number(ctr.branch_id) : undefined,
    branchName: ctr.branch_name || undefined,
    branchCode: ctr.branch_code || undefined,
    branchAddress: ctr.branch_address || undefined,
    branchPhone: ctr.branch_phone || undefined,
    branchAccountCode: ctr.branch_code || ctr.department_code || undefined,
    currency,
    currencyCode,
    academicYear: String(ctr.academic_year || ''),
    learnersCount,
    pricingBasis,
    actualPagesPerLearner,
    actualSheetsPerLearner,
    goodSheets,
    goodPages,
    wasteSheets,
    wastePages,
    printSides: ctr.print_sides || undefined,
    item: {
      assessmentName: String(target.label || `Assessment #${targetSeq}`),
      description: productionDescription || undefined,
      consumedAt: actualCompletionDate || undefined,
      unitPrice: toMoneyNumber(currentAssessmentCharge4),
      learnersCount,
      pagesPerLearner: actualPagesPerLearner,
      sheetsPerLearner: actualSheetsPerLearner,
      goodSheets,
      goodPages,
      wasteSheets,
      wastePages,
      pricingBasis,
    },
    sequence: targetSeq,
    totalAssessments,
    completedToDate: completedAsOfReceipt,
    remainingAssessments: Math.max(0, totalAssessments - completedAsOfReceipt),
    contractValue: toMoneyNumber(contractValue4),
    previousConsumption: toMoneyNumber(previousConsumption4),
    currentAssessmentCharge: toMoneyNumber(currentAssessmentCharge4),
    amountDebited: toMoneyNumber(currentAssessmentCharge4),
    cumulativeConsumption: toMoneyNumber(cumulativeConsumption4),
    totalConsumedToDate: toMoneyNumber(cumulativeConsumption4),
    remainingContractBalance: toMoneyNumber(remainingContractBalance4),
    remainingReservedFunds: toMoneyNumber(reservedAsOfReceipt4),
    unallocatedFunds: toMoneyNumber(unallocatedFunds4),
    walletBalanceAvailable,
    walletBalanceAfter,
    actualWalletDebit: 0,
    fundingSource,
    walletTransactionId,
    ledgerEntryId,
    balanceReconciled,
    notes: target.exam_batch_note || undefined,
    contentHash,
    documentHash: contentHash,
  };
}

export interface ContractWalletMovement {
  id: number;
  date: string;
  type: 'deposit' | 'allocation' | 'completion' | 'refund' | 'forfeit' | 'topup';
  amount: number;
  balanceAfter: number;
  refNumber: string | null;
  memo: string | null;
  journalTxnId: number | null;
  source: 'bank' | 'wallet' | 'gl';
}

/**
 * Reconciling contract money trail (G-27).
 *
 * The previous implementation read `bank_transactions.ref_number = contractNumber`,
 * but wallet deposits and refunds write `ref_number = walletNumber`, so the modal
 * was always empty. This reads the sources that actually exist, in order:
 * wallet allocations, the wallet transactions they point at, bank rows joined on
 * the journal, and — for legacy contracts — the GL lines on the contract's
 * liability account.
 */
async function validateAndResolveContractInvoice(
  tx: Transaction,
  companyId: number,
  contract: ContractRow,
  invoiceId: number,
  opts: { kind: 'deposit' | 'milestone'; excludeMilestoneId?: number; scope?: BranchAccessScope }
): Promise<{ id: number; invoice_number: string }> {
  if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
    throw new AccountingError(400, 'A valid invoiceId is required', 'INVALID_INVOICE_ID');
  }
  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    customer_id: number;
    branch_id: number | null;
    status: string;
    is_sales_receipt: boolean;
  }>(
    `SELECT id, invoice_number, customer_id, branch_id, status, is_sales_receipt
       FROM invoices
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  assertBranchAllowed(inv.branch_id ?? null, opts.scope, 'invoice');
  if (Number(inv.customer_id) !== Number(contract.school_customer_id)) {
    throw new AccountingError(
      403,
      'Invoice belongs to a different customer than the printing contract',
      'INVOICE_CUSTOMER_MISMATCH'
    );
  }
  if (inv.status === 'voided') {
    throw new AccountingError(409, 'Cannot link a voided invoice to a printing contract', 'INVOICE_VOIDED');
  }
  if (inv.is_sales_receipt) {
    throw new AccountingError(409, 'Cannot link a sales receipt as a contract invoice', 'INVOICE_IS_SALES_RECEIPT');
  }
  if (
    contract.branch_id != null &&
    inv.branch_id != null &&
    Number(contract.branch_id) !== Number(inv.branch_id)
  ) {
    throw new AccountingError(
      403,
      'Invoice branch does not match the printing contract branch',
      'BRANCH_OWNERSHIP_MISMATCH'
    );
  }

  // Ensure invoice is not already linked to another contract deposit or milestone
  const dupDeposit = await tx.query<{ id: number }>(
    `SELECT id FROM printing_contracts
      WHERE company_id = $1 AND deposit_invoice_id = $2 AND ($3 = 'milestone' OR id <> $4)
      LIMIT 1`,
    [companyId, invoiceId, opts.kind, contract.id]
  );
  if (dupDeposit.rows.length > 0) {
    throw new AccountingError(
      409,
      'Invoice is already linked as a deposit invoice on a printing contract',
      'INVOICE_ALREADY_LINKED_TO_CONTRACT'
    );
  }
  const dupMilestone = await tx.query<{ id: number }>(
    `SELECT id FROM contract_assessment_milestones
      WHERE company_id = $1 AND linked_invoice_id = $2
        AND ($3::BIGINT IS NULL OR id <> $3::BIGINT)
      LIMIT 1`,
    [companyId, invoiceId, opts.excludeMilestoneId ?? null]
  );
  if (dupMilestone.rows.length > 0) {
    throw new AccountingError(
      409,
      'Invoice is already linked to another contract assessment milestone',
      'INVOICE_ALREADY_LINKED_TO_CONTRACT'
    );
  }

  return { id: Number(inv.id), invoice_number: inv.invoice_number };
}

/** Links a generated retainer invoice to its contract so the link survives reload (G-09). */
export async function linkContractDepositInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  input: { invoiceId: number; invoiceNumber?: string | null },
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');
  const invoiceId = Number(input.invoiceId);
  const inv = await validateAndResolveContractInvoice(tx, companyId, row, invoiceId, {
    kind: 'deposit',
    scope,
  });

  const invoiceNumber = input.invoiceNumber ?? inv.invoice_number ?? null;

  await tx.query(
    `UPDATE printing_contracts
        SET deposit_invoice_id = $3, deposit_invoice_number = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, contractId, invoiceId, invoiceNumber]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_CONTRACT_INVOICE_LINKED',
    tableName: 'printing_contracts',
    recordId: contractId,
    newValues: {
      contractNumber: row.contract_number,
      depositInvoiceId: invoiceId,
      depositInvoiceNumber: invoiceNumber,
    },
  });

  return getPrintingContract(tx, companyId, contractId);
}

/** Links a generated assessment invoice to its milestone (G-09). */
export async function linkMilestoneInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  contractId: number,
  assessmentNumber: number,
  input: { invoiceId: number; invoiceNumber?: string | null },
  scope?: BranchAccessScope
) {
  const row = await loadContract(tx, companyId, contractId, true);
  assertBranchAllowed(row.branch_id ?? null, scope, 'printing contract');
  const ms = await tx.query<{ id: number }>(
    `SELECT id FROM contract_assessment_milestones
      WHERE company_id = $1 AND contract_id = $2 AND assessment_number = $3`,
    [companyId, contractId, assessmentNumber]
  );
  if (ms.rows.length === 0) {
    throw new AccountingError(404, `Assessment #${assessmentNumber} not found`, 'ASSESSMENT_NOT_FOUND');
  }

  const invoiceId = Number(input.invoiceId);
  const inv = await validateAndResolveContractInvoice(tx, companyId, row, invoiceId, {
    kind: 'milestone',
    excludeMilestoneId: Number(ms.rows[0].id),
    scope,
  });
  const invoiceNumber = input.invoiceNumber ?? inv.invoice_number ?? null;

  await tx.query(
    `UPDATE contract_assessment_milestones
        SET linked_invoice_id = $3, linked_invoice_number = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(ms.rows[0].id), invoiceId, invoiceNumber]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRINTING_MILESTONE_INVOICE_LINKED',
    tableName: 'contract_assessment_milestones',
    recordId: contractId,
    newValues: {
      contractNumber: row.contract_number,
      assessmentNumber,
      linkedInvoiceId: invoiceId,
      linkedInvoiceNumber: invoiceNumber,
    },
  });

  return getPrintingContract(tx, companyId, contractId);
}

export async function listContractWalletTransactions(
  tx: Transaction,
  companyId: number,
  contractNumber: string
): Promise<ContractWalletMovement[]> {
  const contractRes = await tx.query<{ id: number; remaining_balance: string; total_prepaid_amount: string }>(
    `SELECT id, remaining_balance, total_prepaid_amount
       FROM printing_contracts
      WHERE company_id = $1 AND contract_number = $2`,
    [companyId, contractNumber]
  );
  if (contractRes.rows.length === 0) {
    throw new AccountingError(404, 'Printing contract not found', 'CONTRACT_NOT_FOUND');
  }
  const contractId = Number(contractRes.rows[0].id);
  const totalPrepaid = toMoneyNumber(parseDecimal4(contractRes.rows[0].total_prepaid_amount));

  // 1. Wallet allocations backing this contract (the only true funding events).
  const allocations = await tx.query<{
    id: number;
    allocation_type: string;
    amount: string;
    created_at: string;
    journal_txn_id: number | null;
    wallet_id: number;
  }>(
    `SELECT a.id, a.allocation_type, a.amount::text AS amount, a.created_at::text AS created_at,
            wt.journal_txn_id, a.wallet_id
       FROM customer_wallet_allocations a
       LEFT JOIN customer_wallet_transactions wt
         ON wt.company_id = a.company_id AND wt.allocation_id = a.id
      WHERE a.company_id = $1 AND a.contract_id = $2
      ORDER BY a.created_at ASC, a.id ASC`,
    [companyId, contractId]
  );

  // 2. Bank rows that share a journal with any of the above or with the contract.
  const journalIds = allocations.rows
    .map(r => r.journal_txn_id)
    .filter((id): id is number => id != null);
  const bankRows = journalIds.length
    ? await tx.query<{
        id: number;
        txn_date: string;
        txn_type: string;
        amount: string;
        ref_number: string | null;
        memo: string | null;
        journal_txn_id: number | null;
      }>(
        `SELECT id, txn_date::text AS txn_date, txn_type, amount::text AS amount,
                ref_number, memo, journal_txn_id
           FROM bank_transactions
          WHERE company_id = $1 AND journal_txn_id = ANY($2::BIGINT[])
          ORDER BY txn_date ASC, id ASC`,
        [companyId, journalIds]
      )
    : { rows: [] as any[] };

  const movements: Array<Omit<ContractWalletMovement, 'balanceAfter'>> = [];

  for (const a of allocations.rows) {
    const amount = toMoneyNumber(parseDecimal4(a.amount));
    movements.push({
      id: Number(a.id),
      date: a.created_at.slice(0, 10),
      type: a.allocation_type === 'contract' ? 'allocation' : 'deposit',
      amount,
      refNumber: null,
      memo: `Wallet allocation (${a.wallet_id})`,
      journalTxnId: a.journal_txn_id,
      source: 'wallet',
    });
  }

  // Bank rows already represented by a wallet allocation above would double-count
  // the same journal, so only rows on journals we have not seen are added here.
  const coveredJournalIds = new Set(
    allocations.rows.map(r => r.journal_txn_id).filter((id): id is number => id != null)
  );
  for (const b of bankRows.rows) {
    if (b.journal_txn_id != null && coveredJournalIds.has(Number(b.journal_txn_id))) continue;
    movements.push({
      id: 10_000_000 + Number(b.id),
      date: b.txn_date,
      type: b.txn_type === 'Deposit' ? 'topup' : 'refund',
      amount: toMoneyNumber(parseDecimal4(b.amount)),
      refNumber: b.ref_number,
      memo: b.memo,
      journalTxnId: b.journal_txn_id,
      source: 'bank',
    });
  }

  // 3. Legacy fallback: GL lines on the contract's liability account when no
  //    wallet allocation or bank row exists at all.
  if (movements.length === 0) {
    const liabilityRes = await tx.query<{ liability_account_id: number | null }>(
      `SELECT liability_account_id FROM printing_contracts
        WHERE company_id = $1 AND id = $2`,
      [companyId, contractId]
    );
    const liabilityAccountId = liabilityRes.rows[0]?.liability_account_id ?? null;
    if (liabilityAccountId != null) {
      const gl = await tx.query<{
        id: number;
        txn_date: string;
        debit: string;
        credit: string;
        description: string | null;
        entry_number: string | null;
      }>(
        `SELECT jl.id, t.txn_date::text AS txn_date, jl.debit::text AS debit,
                jl.credit::text AS credit, jl.description, t.entry_number
           FROM journal_lines jl
           JOIN journal_transactions t ON t.company_id = jl.company_id AND t.id = jl.journal_txn_id
          WHERE jl.company_id = $1 AND jl.account_id = $2
            AND (t.source_type = 'printing_contract' OR t.source_type IS NULL)
          ORDER BY t.txn_date ASC, jl.id ASC`,
        [companyId, liabilityAccountId]
      );
      for (const g of gl.rows) {
        // Liability increases on credit (funding), decreases on debit (completion).
        const credit = toMoneyNumber(parseDecimal4(g.credit));
        const debit = toMoneyNumber(parseDecimal4(g.debit));
        movements.push({
          id: 20_000_000 + Number(g.id),
          date: g.txn_date,
          type: credit > 0 ? 'allocation' : 'completion',
          amount: credit > 0 ? credit : debit,
          refNumber: g.entry_number,
          memo: g.description,
          journalTxnId: null,
          source: 'gl',
        });
      }
    }
  }

  movements.sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));

  // Running balance from zero: each allocation adds retainer, each completion,
  // refund or forfeiture draws it down, so the last row lands on remaining_balance.
  let running = 0;
  return movements.map(m => {
    const signed = m.type === 'completion' || m.type === 'refund' || m.type === 'forfeit' ? -m.amount : m.amount;
    running = Math.round((running + signed) * 10000) / 10000;
    return { ...m, balanceAfter: running };
  });
}

/* ------------------------------------------------------------------ *
 * Examination papers — status transitions + removal
 * ------------------------------------------------------------------ */

type ExamPaperRow = {
  id: number;
  batch_id: number;
  exam_batch_group_id: number | null;
  job_number: string;
  school_customer_id: number;
  contract_id: number | null;
  assessment_number: number | null;
  assessment_name: string;
  class_name: string;
  learners_count: number;
  price_per_learner: string;
  subject_name: string;
  pages: number;
  sheets_per_learner: number | null;
  actual_pages_per_learner: number | null;
  actual_sheets_per_learner: number | null;
  copies: number;
  teacher_copies: number | null;
  planned_production_quantity: number | null;
  billable_quantity: number | null;
  accepted_learner_quantity: number | null;
  damaged_teacher_copies: number | null;
  damaged_learner_copies: number | null;
  replacement_teacher_copies: number | null;
  replacement_learner_copies: number | null;
  paper_spec_id: number | null;
  raw_paper_item_id: number;
  raw_toner_item_id: number;
  print_side: string;
  binding_type: string;
  paper_size: string;
  printing_item_id: number | null;
  production_job_id: number | null;
  sheets_used: string;
  impressions_used: string;
  paper_cost: string;
  toner_cost: string;
  material_cost: string;
  status: string;
  production_date: string;
  invoice_id: number | null;
  delivery_note_id: number | null;
  qc_status: string;
  qc_approved_copies: number;
  good_copies: number;
  spoiled_copies: number;
  waste_sheets: string;
  waste_pages: string;
  cost_status: string;
  cost_warnings: any;
  started_at: string | null;
  completed_at: string | null;
  packed_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  reprint_of_paper_id: number | null;
  reprint_reason: string | null;
  production_version: number;
  qc_notes: string | null;
  package_count: number | null;
  seal_reference: string | null;
  created_by: number | null;
  notes: string | null;
};

const EXAM_PAPER_SELECT = `
  SELECT p.id, p.batch_id, b.exam_batch_group_id, p.job_number,
         b.school_customer_id, b.contract_id, b.assessment_number,
         b.assessment_name, b.class_name, b.learners_count, b.price_per_learner,
         p.subject_name, p.pages, p.sheets_per_learner,
         p.actual_pages_per_learner, p.actual_sheets_per_learner, p.copies,
         p.teacher_copies, p.planned_production_quantity, p.billable_quantity,
         p.accepted_learner_quantity, p.damaged_teacher_copies, p.damaged_learner_copies,
         p.replacement_teacher_copies, p.replacement_learner_copies,
         p.paper_spec_id,
         p.raw_paper_item_id, p.raw_toner_item_id, p.print_side, p.binding_type,
         p.paper_size, p.printing_item_id, p.production_job_id,
         p.sheets_used, p.impressions_used, p.paper_cost, p.toner_cost, p.material_cost,
         p.status, p.production_date::text AS production_date, p.invoice_id,
         p.delivery_note_id, p.qc_status, p.qc_approved_copies, p.good_copies,
         p.spoiled_copies, p.waste_sheets, p.waste_pages, p.cost_status, p.cost_warnings,
         p.started_at::text AS started_at, p.completed_at::text AS completed_at,
         p.packed_at::text AS packed_at, p.dispatched_at::text AS dispatched_at,
         p.delivered_at::text AS delivered_at, p.cancelled_at::text AS cancelled_at,
         p.reprint_of_paper_id, p.reprint_reason, p.production_version,
         p.qc_notes, p.package_count, p.seal_reference,
         p.created_by, p.notes
    FROM exam_papers p
    JOIN exam_assessment_batches b
      ON b.company_id = p.company_id AND b.id = p.batch_id`;

function serializeExamPaper(r: ExamPaperRow) {
  const learnersCount = Number(r.learners_count);
  const pricePerLearner = toNum(r.price_per_learner);
  return {
    id: String(r.id),
    backendId: Number(r.id),
    batchId: Number(r.batch_id),
    examBatchGroupId: r.exam_batch_group_id != null ? Number(r.exam_batch_group_id) : undefined,
    jobNumber: r.job_number,
    schoolCustomerId: String(r.school_customer_id),
    assessmentName: r.assessment_name,
    className: r.class_name,
    learnersCount,
    pricePerLearner,
    subjectName: r.subject_name,
    pages: Number(r.pages),
    sheetsPerLearner: r.sheets_per_learner != null ? Number(r.sheets_per_learner) : undefined,
    actualPagesPerLearner: r.actual_pages_per_learner != null ? Number(r.actual_pages_per_learner) : undefined,
    actualSheetsPerLearner: r.actual_sheets_per_learner != null ? Number(r.actual_sheets_per_learner) : undefined,
    copies: Number(r.copies),
    teacherCopies: r.teacher_copies != null ? Number(r.teacher_copies) : undefined,
    plannedProductionQuantity: r.planned_production_quantity != null ? Number(r.planned_production_quantity) : undefined,
    billableQuantity: r.billable_quantity != null ? Number(r.billable_quantity) : undefined,
    acceptedLearnerQuantity: r.accepted_learner_quantity != null ? Number(r.accepted_learner_quantity) : undefined,
    damagedTeacherCopies: r.damaged_teacher_copies != null ? Number(r.damaged_teacher_copies) : undefined,
    damagedLearnerCopies: r.damaged_learner_copies != null ? Number(r.damaged_learner_copies) : undefined,
    replacementTeacherCopies: r.replacement_teacher_copies != null ? Number(r.replacement_teacher_copies) : undefined,
    replacementLearnerCopies: r.replacement_learner_copies != null ? Number(r.replacement_learner_copies) : undefined,
    paperSize: r.paper_size,
    printSide: r.print_side,
    bindingType: r.binding_type,
    paperSpecId: r.paper_spec_id != null ? String(r.paper_spec_id) : undefined,
    printingItemId: r.printing_item_id != null ? String(r.printing_item_id) : undefined,
    productionJobId: r.production_job_id != null ? Number(r.production_job_id) : undefined,
    rawPaperItemId: String(r.raw_paper_item_id),
    rawTonerItemId: String(r.raw_toner_item_id),
    ratePerPage: 0,
    totalAmount: Number((learnersCount * pricePerLearner).toFixed(2)),
    sheetsUsed: toNum(r.sheets_used),
    impressionsUsed: toNum(r.impressions_used),
    paperCost: toNum(r.paper_cost),
    tonerCost: toNum(r.toner_cost),
    materialCost: toNum(r.material_cost),
    status: r.status,
    productionDate: r.production_date,
    contractId: r.contract_id != null ? String(r.contract_id) : undefined,
    assessmentNumber: r.assessment_number != null ? Number(r.assessment_number) : undefined,
    backendInvoiceId: r.invoice_id != null ? Number(r.invoice_id) : undefined,
    invoiceId: r.invoice_id != null ? String(r.invoice_id) : undefined,
    deliveryNoteId: r.delivery_note_id != null ? Number(r.delivery_note_id) : undefined,
    qcStatus: r.qc_status,
    qcApprovedCopies: Number(r.qc_approved_copies),
    goodCopies: Number(r.good_copies),
    spoiledCopies: Number(r.spoiled_copies),
    wasteSheets: toNum(r.waste_sheets),
    wastePages: toNum(r.waste_pages),
    costStatus: r.cost_status,
    costWarnings: Array.isArray(r.cost_warnings) ? r.cost_warnings : [],
    startedAt: r.started_at ?? undefined,
    completedAt: r.completed_at ?? undefined,
    packedAt: r.packed_at ?? undefined,
    dispatchedAt: r.dispatched_at ?? undefined,
    deliveredAt: r.delivered_at ?? undefined,
    cancelledAt: r.cancelled_at ?? undefined,
    reprintOfPaperId: r.reprint_of_paper_id != null ? Number(r.reprint_of_paper_id) : undefined,
    reprintReason: r.reprint_reason ?? undefined,
    productionVersion: Number(r.production_version ?? 1),
    qcNotes: r.qc_notes ?? undefined,
    packageCount: r.package_count != null ? Number(r.package_count) : undefined,
    sealReference: r.seal_reference ?? undefined,
    createdBy: r.created_by != null ? Number(r.created_by) : undefined,
    notes: r.notes ?? undefined,
  };
}

/**
 * Edit an examination paper's details before production begins.
 *
 * Guardrails:
 *  - Only editable while the paper is `queued` and the batch spec is not frozen
 *    (once the specification is approved/production starts, use a controlled
 *    reprint instead).
 *  - D3: teacher copies are fixed (never user-editable); planned production =
 *    learner copies + teacher copies and billable = learner copies.
 *  - The linked printing job's ordered quantity is kept in sync so the press run
 *    produces the edited quantity.
 *  - Every edit is appended to the immutable `exam_paper_events` timeline.
 */
export async function updateExamPaperDetails(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paperId: number,
  input: {
    subjectName?: string;
    pages?: number;
    copies?: number;
    printSide?: string;
    bindingType?: string;
    paperSize?: string;
    productionDate?: string | null;
    notes?: string | null;
    reason?: string | null;
    idempotencyKey?: string | null;
  }
) {
  const route = 'exam_paper_edit';
  const claim = await claimPrintingIdempotency(
    tx,
    companyId,
    route,
    input.idempotencyKey,
    actor.userId,
    { paperId, ...input }
  );
  if (claim.replay) return claim.replay.body.paper;

  const res = await tx.query<{
    id: number;
    batch_id: number;
    job_number: string;
    status: string;
    subject_name: string;
    pages: number;
    copies: number;
    teacher_copies: number | null;
    print_side: string;
    binding_type: string;
    paper_size: string;
    production_job_id: number | null;
    spec_frozen: boolean;
  }>(
    `SELECT p.id, p.batch_id, p.job_number, p.status, p.subject_name, p.pages, p.copies,
            p.teacher_copies, p.print_side, p.binding_type, p.paper_size, p.production_job_id,
            b.spec_frozen
       FROM exam_papers p
       JOIN exam_assessment_batches b
         ON b.company_id = p.company_id AND b.id = p.batch_id
      WHERE p.company_id = $1 AND p.id = $2
      FOR UPDATE OF p`,
    [companyId, paperId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const p = res.rows[0];

  if (p.status !== 'queued') {
    throw new AccountingError(
      409,
      `Examination paper ${p.job_number} can only be edited while queued (current status: ${p.status})`,
      'EXAM_PAPER_NOT_EDITABLE'
    );
  }
  if (p.spec_frozen) {
    throw new AccountingError(
      409,
      `The production specification for ${p.job_number} is frozen; cancel and raise a controlled reprint to change it`,
      'EXAM_SPEC_FROZEN'
    );
  }

  const teacherCopies = p.teacher_copies != null ? Number(p.teacher_copies) : 2;

  const nextCopies = input.copies != null ? Number(input.copies) : Number(p.copies);
  if (!Number.isInteger(nextCopies) || nextCopies <= 0) {
    throw new AccountingError(400, 'copies must be a positive integer', 'INVALID_PAPER_QUANTITY');
  }
  const nextPages = input.pages != null ? Number(input.pages) : Number(p.pages);
  if (!Number.isInteger(nextPages) || nextPages <= 0) {
    throw new AccountingError(400, 'pages must be a positive integer', 'INVALID_PAPER_PAGES');
  }
  const nextSubject =
    input.subjectName != null ? String(input.subjectName).trim() : p.subject_name;
  if (!nextSubject) {
    throw new AccountingError(400, 'subjectName cannot be blank', 'MISSING_BATCH_FIELDS');
  }
  const nextProductionDate =
    input.productionDate != null ? assertIsoDate(input.productionDate, 'productionDate') : null;

  // D3: teacher copies are fixed; planned = learner + teacher, billable = learner.
  const nextPlanned = nextCopies + teacherCopies;
  const nextBillable = nextCopies;

  const changed =
    nextSubject !== p.subject_name ||
    nextPages !== Number(p.pages) ||
    nextCopies !== Number(p.copies) ||
    input.printSide !== undefined ||
    input.bindingType !== undefined ||
    input.paperSize !== undefined ||
    input.productionDate !== undefined ||
    input.notes !== undefined;

  if (changed) {
    await tx.query(
      `UPDATE exam_papers
          SET subject_name = $3,
              pages = $4,
              copies = $5,
              planned_production_quantity = $6,
              billable_quantity = $7,
              print_side = COALESCE($8, print_side),
              binding_type = COALESCE($9, binding_type),
              paper_size = COALESCE($10, paper_size),
              production_date = COALESCE($11::DATE, production_date),
              notes = COALESCE($12, notes),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        paperId,
        nextSubject,
        nextPages,
        nextCopies,
        nextPlanned,
        nextBillable,
        input.printSide ?? null,
        input.bindingType ?? null,
        input.paperSize ?? null,
        nextProductionDate,
        input.notes != null ? String(input.notes).trim() || null : null,
      ]
    );

    // Keep the linked production job in sync so it produces the edited quantity.
    if (p.production_job_id != null) {
      await tx.query(
        `UPDATE printing_jobs
            SET pages = $3,
                copies = $4,
                ordered_qty = $5,
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(p.production_job_id), nextPages, nextPlanned, nextPlanned]
      );
    }

    await insertExamPaperEvent(tx, {
      companyId,
      batchId: Number(p.batch_id),
      paperId,
      eventType: 'edited',
      fromStatus: p.status,
      toStatus: p.status,
      actorUserId: actor.userId,
      reason: input.reason ?? 'Examination paper details edited',
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:edit:${paperId}` : null,
      metadata: {
        previous: {
          subjectName: p.subject_name,
          pages: Number(p.pages),
          copies: Number(p.copies),
          printSide: p.print_side,
          bindingType: p.binding_type,
          paperSize: p.paper_size,
        },
        updated: {
          subjectName: nextSubject,
          pages: nextPages,
          copies: nextCopies,
          plannedProductionQuantity: nextPlanned,
          billableQuantity: nextBillable,
        },
      },
    });

    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'EXAM_PAPER_EDITED',
      tableName: 'exam_papers',
      recordId: paperId,
      newValues: {
        jobNumber: p.job_number,
        previousCopies: Number(p.copies),
        copies: nextCopies,
        pages: nextPages,
        plannedProductionQuantity: nextPlanned,
      },
    });
  }

  const updated = await tx.query<ExamPaperRow>(
    `${EXAM_PAPER_SELECT}
      WHERE p.company_id = $1 AND p.id = $2`,
    [companyId, paperId]
  );
  if (updated.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const paper = serializeExamPaper(updated.rows[0]);

  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 200, { paper });
  return paper;
}

export async function listExamPapers(tx: Transaction, companyId: number) {
  const res = await tx.query<ExamPaperRow>(
    `${EXAM_PAPER_SELECT}
      WHERE p.company_id = $1
      ORDER BY p.id DESC`,
    [companyId]
  );
  return res.rows.map(serializeExamPaper);
}

export type ExamPaperStatusValue =
  | 'queued'
  | 'printing'
  | 'completed'
  | 'qc_hold'
  | 'qc_passed'
  | 'packed'
  | 'dispatched';

/**
 * Server-enforced examination production transition matrix. Only the listed
 * edges may be taken; invoiced/cancelled papers are terminal for this endpoint.
 * Each edge has a matching permission enforced at the route layer:
 *   queued -> printing        exams:produce
 *   printing -> completed     exams:qc
 *   printing -> qc_passed     exams:qc
 *   printing -> qc_hold       exams:qc
 *   qc_hold -> printing       exams:produce
 *   qc_passed -> packed       exams:dispatch
 *   packed -> dispatched      exams:dispatch
 *   dispatched -> delivered   exams:deliver
 */
export const EXAM_STATUS_ALLOWED: Record<string, string[]> = {
  draft: ['scheduled', 'queued', 'cancelled'],
  scheduled: ['queued', 'cancelled'],
  queued: ['printing', 'cancelled'],
  reserved: ['printing', 'cancelled'],
  printing: ['completed', 'qc_passed', 'qc_hold', 'queued', 'cancelled'],
  qc_hold: ['printing', 'qc_passed', 'cancelled'],
  qc_passed: ['completed', 'packed', 'delivered', 'cancelled'],
  completed: ['packed', 'dispatched', 'delivered', 'cancelled'],
  packed: ['dispatched', 'delivered', 'cancelled'],
  dispatched: ['delivered'],
  delivered: ['invoiced'],
  invoiced: [],
  cancelled: [],
  reprinted: [],
};

export async function updateExamPaperStatus(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paperId: number,
  nextStatus: ExamPaperStatusValue,
  options: {
    reason?: string | null;
    goodCopies?: number;
    spoiledCopies?: number;
    packageCount?: number;
    sealReference?: string | null;
    qcNotes?: string | null;
  } = {}
) {
  const res = await tx.query<{
    id: number;
    batch_id: number;
    job_number: string;
    status: string;
    copies: number;
    teacher_copies: number | null;
    planned_production_quantity: number | null;
    production_job_id: number | null;
    sheets_used: string;
    impressions_used: string;
  }>(
    `SELECT id, batch_id, job_number, status, copies,
            teacher_copies, planned_production_quantity, production_job_id,
            sheets_used::text, impressions_used::text
       FROM exam_papers
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, paperId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const paper = res.rows[0];
  if (paper.status === 'invoiced' || paper.status === 'cancelled') {
    throw new AccountingError(
      409,
      `${paper.status} examination papers cannot change status`,
      'INVALID_EXAM_STATUS_TRANSITION'
    );
  }

  const legal = EXAM_STATUS_ALLOWED[paper.status] ?? [];
  if (!legal.includes(nextStatus)) {
    throw new AccountingError(
      409,
      `Cannot move an examination paper from ${paper.status} to ${nextStatus}`,
      'INVALID_EXAM_STATUS_TRANSITION'
    );
  }
  const reason = String(options.reason || '').trim();
  if ((nextStatus === 'queued' || nextStatus === 'qc_hold') && !reason) {
    throw new AccountingError(
      400,
      nextStatus === 'qc_hold'
        ? 'A QC failure reason is required to place an examination paper on QC hold'
        : 'A reason is required to move a printing paper back to queued',
      'REASON_REQUIRED'
    );
  }

  const teacherCopies = paper.teacher_copies != null ? Number(paper.teacher_copies) : 2;
  const plannedQty =
    paper.planned_production_quantity != null
      ? Number(paper.planned_production_quantity)
      : Number(paper.copies) + teacherCopies;

  const goodCopies =
    options.goodCopies != null && Number.isInteger(Number(options.goodCopies))
      ? Number(options.goodCopies)
      : plannedQty;
  const spoiledCopies =
    options.spoiledCopies != null && Number.isInteger(Number(options.spoiledCopies))
      ? Number(options.spoiledCopies)
      : 0;
  if (
    goodCopies < 0 ||
    spoiledCopies < 0 ||
    spoiledCopies > plannedQty ||
    ((nextStatus === 'completed' || nextStatus === 'qc_passed') &&
      goodCopies + spoiledCopies > plannedQty)
  ) {
    throw new AccountingError(
      400,
      'Good and spoiled copies must be non-negative and cannot exceed the planned production quantity',
      'INVALID_QC_QUANTITY'
    );
  }

  // D3: teacher copies are fulfilled first and never invoiced. The accepted
  // (billable) learner quantity is the good output minus the teacher allowance,
  // clamped to zero so a short run reduces billable learner copies.
  const acceptedLearnerQty = Math.max(0, goodCopies - teacherCopies);

  let productionJobId: number | null = paper.production_job_id ? Number(paper.production_job_id) : null;
  let journalTxnId: number | null = null;

  // New server-authoritative papers have a linked printing_jobs row. Drive the
  // existing production/inventory/accounting services rather than mutating
  // exam status in isolation. Legacy papers without a production job keep the
  // original status-only behaviour for backward compatibility.
  if (productionJobId != null) {
    if (nextStatus === 'printing') {
      if (paper.status === 'qc_hold') {
        // Rework after QC failure: materials are already issued and the press
        // run was already counted, so only the execution checkpoint moves back.
        // Adding production quantity again would double-count output.
        await tx.query(
          `UPDATE exam_papers
              SET status = 'printing', qc_status = 'in_progress', qc_notes = $3
            WHERE company_id = $1 AND id = $2`,
          [companyId, paperId, options.qcNotes ?? reason]
        );
      } else {
        const jobRes = await tx.query<{ budget_approved_at: string | null }>(
          `SELECT budget_approved_at::text
             FROM printing_jobs
            WHERE company_id = $1 AND id = $2
            FOR UPDATE`,
          [companyId, productionJobId]
        );
        if (jobRes.rows.length === 0) {
          throw new AccountingError(409, 'Linked production job not found for examination paper', 'EXAM_PRODUCTION_JOB_MISSING');
        }
        if (!jobRes.rows[0].budget_approved_at) {
          await approveJobBudget(tx, companyId, actor, productionJobId);
        }
        await reserveJobMaterials(tx, companyId, actor, productionJobId);
        const issued = await issueJobMaterials(tx, companyId, actor, productionJobId);
        journalTxnId = issued.journalTxnId;

        await recordProductionOperation(tx, companyId, actor, productionJobId, {
          stage: 'press_run',
          producedQtyAdded: plannedQty,
          goodSheets: Number(paper.sheets_used),
          spoilageSheets: 0,
          impressionsRun: Number(paper.impressions_used),
          operationDate: new Date().toISOString().slice(0, 10),
          notes: 'Examination paper press run',
        });

        await tx.query(
          `UPDATE exam_papers
              SET status = 'printing', started_at = NOW(), qc_status = 'in_progress'
            WHERE company_id = $1 AND id = $2`,
          [companyId, paperId]
        );
      }
    } else if (nextStatus === 'completed' || nextStatus === 'qc_passed') {
      const jobRes = await tx.query<{ produced_good_qty: string; status: string }>(
        `SELECT produced_good_qty::text, status FROM printing_jobs
          WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, productionJobId]
      );
      if (jobRes.rows.length === 0) {
        throw new AccountingError(409, 'Linked production job not found for examination paper', 'EXAM_PRODUCTION_JOB_MISSING');
      }
      if (Number(jobRes.rows[0].produced_good_qty) <= 0) {
        throw new AccountingError(
          409,
          'Production must be started before the examination paper can complete QC',
          'EXAM_PRODUCTION_NOT_STARTED'
        );
      }
      await recordQualityInspection(tx, companyId, actor, productionJobId, {
        sampleSize: plannedQty,
        defectCount: spoiledCopies,
        registrationOk: true,
        printDensityOk: true,
        bindingOk: true,
        disposition: 'approved',
        approvedQty: goodCopies,
        notes: options.qcNotes ?? 'Examination paper QC approval',
      });
      await tx.query(
        `UPDATE exam_papers
            SET status = $4, qc_status = 'passed',
                qc_approved_copies = $3, good_copies = $3, spoiled_copies = $5,
                accepted_learner_quantity = $6, billable_quantity = $6,
                qc_notes = $7, completed_at = COALESCE(completed_at, NOW())
          WHERE company_id = $1 AND id = $2`,
        [companyId, paperId, goodCopies, nextStatus, spoiledCopies, acceptedLearnerQty, options.qcNotes ?? null]
      );
    } else if (nextStatus === 'qc_hold') {
      await recordQualityInspection(tx, companyId, actor, productionJobId, {
        sampleSize: plannedQty,
        defectCount: spoiledCopies > 0 ? spoiledCopies : 1,
        registrationOk: false,
        printDensityOk: false,
        bindingOk: false,
        disposition: 'rejected',
        notes: reason,
      });
      await tx.query(
        `UPDATE exam_papers
            SET status = 'qc_hold', qc_status = 'failed', qc_notes = $3
          WHERE company_id = $1 AND id = $2`,
        [companyId, paperId, options.qcNotes ?? reason]
      );
    } else if (nextStatus === 'packed') {
      if (options.packageCount != null && (!Number.isInteger(Number(options.packageCount)) || Number(options.packageCount) < 0)) {
        throw new AccountingError(400, 'packageCount must be a non-negative integer', 'INVALID_PACKAGE_COUNT');
      }
      await tx.query(
        `UPDATE exam_papers
            SET status = 'packed', packed_at = NOW(),
                package_count = $3, seal_reference = $4
          WHERE company_id = $1 AND id = $2`,
        [
          companyId,
          paperId,
          options.packageCount != null ? Number(options.packageCount) : null,
          options.sealReference ?? null,
        ]
      );
    } else if (nextStatus === 'dispatched') {
      await tx.query(
        `UPDATE exam_papers SET status = 'dispatched', dispatched_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, paperId]
      );
    } else if (nextStatus === 'queued') {
      const issuedRes = await tx.query<{ issued: string }>(
        `SELECT COALESCE(SUM(issued_usage_qty), 0)::text AS issued
           FROM job_material_requirements
          WHERE company_id = $1 AND printing_job_id = $2`,
        [companyId, productionJobId]
      );
      if (Number(issuedRes.rows[0]?.issued || 0) > 0) {
        throw new AccountingError(
          409,
          'Materials have already been issued. Record a controlled rework/return before moving this paper back to queued.',
          'REWORK_AFTER_MATERIAL_ISSUE'
        );
      }
      await tx.query(
        `UPDATE exam_papers SET status = 'queued', started_at = NULL WHERE company_id = $1 AND id = $2`,
        [companyId, paperId]
      );
    }
  } else {
    await tx.query(`UPDATE exam_papers SET status = $1 WHERE company_id = $2 AND id = $3`, [
      nextStatus,
      companyId,
      paperId,
    ]);
  }

  await insertExamPaperEvent(tx, {
    companyId,
    batchId: Number(paper.batch_id),
    paperId,
    eventType: 'status_changed',
    fromStatus: paper.status,
    toStatus: nextStatus,
    actorUserId: actor.userId,
    reason: options.reason ?? null,
    quantityDelta: nextStatus === 'qc_passed' || nextStatus === 'completed' ? goodCopies : null,
    journalTxnId,
    metadata: { productionJobId, spoiledCopies },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_PAPER_STATUS_UPDATED',
    tableName: 'exam_papers',
    recordId: paperId,
    oldValues: { status: paper.status },
    newValues: {
      status: nextStatus,
      reason: options.reason ?? null,
      productionJobId,
      journalTxnId,
      goodCopies,
      spoiledCopies,
      packageCount: options.packageCount ?? null,
    },
  });

  return { paperId, jobNumber: paper.job_number, status: nextStatus, productionJobId, journalTxnId };
}

export interface CompleteExamClassProductionInput {
  actualPagesPerLearner: number;
  actualSheetsPerLearner: number;
  wastageSheets: number;
  wastagePrintedPages: number;
  notes?: string | null;
  idempotencyKey?: string | null;
}

/**
 * Complete production for an examination class batch using exact printed pages
 * per learner, exact sheets per learner, and exact sheet / printed-page wastage.
 * Deducts both good and wastage quantities from raw material inventory via FIFO,
 * posts the WIP journal entries, records actual consumption & waste on the linked
 * production job, and marks all active class papers completed/QC-passed.
 */
export async function completeExamClassProduction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  batchId: number,
  input: CompleteExamClassProductionInput
) {
  if (!hasPermission(actor.role, 'exams:produce') || !hasPermission(actor.role, 'exams:qc')) {
    throw new AccountingError(
      403,
      'Completing class production requires both exams:produce and exams:qc permissions',
      'EXAMS_PRODUCTION_PERMISSION_REQUIRED'
    );
  }

  const actualPagesPerLearner = Number(input.actualPagesPerLearner);
  const actualSheetsPerLearner = Number(input.actualSheetsPerLearner);
  const wastageSheets = Number(input.wastageSheets ?? 0);
  const wastagePrintedPages = Number(input.wastagePrintedPages ?? 0);

  if (!Number.isInteger(actualPagesPerLearner) || actualPagesPerLearner <= 0) {
    throw new AccountingError(400, 'Exact printed pages per learner must be a positive integer', 'INVALID_ACTUAL_PAGES');
  }
  if (!Number.isInteger(actualSheetsPerLearner) || actualSheetsPerLearner <= 0) {
    throw new AccountingError(400, 'Exact sheets per learner must be a positive integer', 'INVALID_ACTUAL_SHEETS');
  }
  if (!Number.isFinite(wastageSheets) || wastageSheets < 0 || !Number.isInteger(wastageSheets)) {
    throw new AccountingError(400, 'Wastage sheets must be a non-negative integer', 'INVALID_WASTAGE_SHEETS');
  }
  if (!Number.isFinite(wastagePrintedPages) || wastagePrintedPages < 0 || !Number.isInteger(wastagePrintedPages)) {
    throw new AccountingError(400, 'Wasted printed pages must be a non-negative integer', 'INVALID_WASTAGE_PAGES');
  }

  const route = `exam_class_complete_${batchId}`;
  const claim = await claimPrintingIdempotency(
    tx,
    companyId,
    route,
    input.idempotencyKey,
    actor.userId,
    { batchId, actualPagesPerLearner, actualSheetsPerLearner, wastageSheets, wastagePrintedPages }
  );
  if (claim.replay) return claim.replay.body.result;

  const batchRes = await tx.query<{
    id: number;
    assessment_name: string;
    class_name: string;
    learners_count: number;
    status: string;
  }>(
    `SELECT id, assessment_name, class_name, learners_count, status
       FROM exam_assessment_batches
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, batchId]
  );
  if (batchRes.rows.length === 0) {
    throw new AccountingError(404, 'Examination class batch not found in active company', 'EXAM_BATCH_NOT_FOUND');
  }
  const batch = batchRes.rows[0];

  const papersRes = await tx.query<{
    id: number;
    batch_id: number;
    job_number: string;
    status: string;
    pages: number;
    copies: number;
    teacher_copies: number | null;
    planned_production_quantity: number | null;
    production_job_id: number | null;
    raw_paper_item_id: number;
    raw_toner_item_id: number;
    sheets_used: string;
    impressions_used: string;
  }>(
    `SELECT id, batch_id, job_number, status, pages, copies,
            teacher_copies, planned_production_quantity, production_job_id,
            raw_paper_item_id, raw_toner_item_id,
            sheets_used::text, impressions_used::text
       FROM exam_papers
      WHERE company_id = $1 AND batch_id = $2
        AND status NOT IN ('cancelled', 'reprinted')
      ORDER BY id ASC
      FOR UPDATE`,
    [companyId, batchId]
  );
  if (papersRes.rows.length === 0) {
    throw new AccountingError(400, 'No active examination papers found for this class batch', 'NO_PAPERS');
  }

  for (const p of papersRes.rows) {
    if (p.status === 'qc_hold') {
      throw new AccountingError(409, `Paper ${p.job_number} is on QC hold and must be resolved first`, 'QC_HOLD_UNRESOLVED');
    }
    if (!['queued', 'reserved', 'printing'].includes(p.status)) {
      throw new AccountingError(
        409,
        `Class ${batch.class_name} production is already ${p.status}`,
        'EXAM_CLASS_ALREADY_COMPLETED'
      );
    }
    if (!p.production_job_id) {
      throw new AccountingError(409, `Paper ${p.job_number} has no linked production job`, 'EXAM_PRODUCTION_JOB_MISSING');
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const paperCount = papersRes.rows.length;
  const totalPlannedSheets = papersRes.rows.reduce((s, r) => s + Math.max(1, Number(r.sheets_used || 1)), 0);
  const totalPlannedImp = papersRes.rows.reduce((s, r) => s + Math.max(1, Number(r.impressions_used || 1)), 0);

  let remWasteSheets = wastageSheets;
  let remWastePages = wastagePrintedPages;
  let totalGoodSheetsClass = 0;
  let totalGoodPagesClass = 0;
  let totalDeductedSheetsClass = 0;
  let totalDeductedPagesClass = 0;
  let totalPaperCostClass4 = 0n;
  let totalTonerCostClass4 = 0n;
  const updatedPaperIds: number[] = [];

  for (let idx = 0; idx < paperCount; idx++) {
    const p = papersRes.rows[idx];
    const jobId = Number(p.production_job_id);
    const teacherCopies = p.teacher_copies != null ? Number(p.teacher_copies) : 2;
    const copies = Number(p.copies);
    const productionCopies =
      p.planned_production_quantity != null ? Number(p.planned_production_quantity) : copies + teacherCopies;

    // For a single-pack class batch (the normal case), assign 100% of entered actuals
    // and wastage directly; if multiple subject papers exist, allocate wastage & totals
    // proportionally so the class sum matches the user's exact figures.
    const isLast = idx === paperCount - 1;
    let paperGoodSheets: number;
    let paperGoodImp: number;
    if (paperCount === 1) {
      paperGoodSheets = actualSheetsPerLearner * productionCopies;
      paperGoodImp = actualPagesPerLearner * productionCopies;
    } else {
      const sheetWeight = Math.max(1, Number(p.sheets_used || 1)) / totalPlannedSheets;
      const impWeight = Math.max(1, Number(p.impressions_used || 1)) / totalPlannedImp;
      const classGoodSheetsTotal = actualSheetsPerLearner * productionCopies;
      const classGoodImpTotal = actualPagesPerLearner * productionCopies;
      paperGoodSheets = isLast
        ? Math.max(1, classGoodSheetsTotal - totalGoodSheetsClass)
        : Math.max(1, Math.round(classGoodSheetsTotal * sheetWeight));
      paperGoodImp = isLast
        ? Math.max(1, classGoodImpTotal - totalGoodPagesClass)
        : Math.max(1, Math.round(classGoodImpTotal * impWeight));
    }

    const paperWasteSheets = isLast
      ? remWasteSheets
      : Math.min(remWasteSheets, Math.round((wastageSheets * Math.max(1, Number(p.sheets_used || 1))) / totalPlannedSheets));
    remWasteSheets -= paperWasteSheets;

    const paperWastePages = isLast
      ? remWastePages
      : Math.min(remWastePages, Math.round((wastagePrintedPages * Math.max(1, Number(p.impressions_used || 1))) / totalPlannedImp));
    remWastePages -= paperWastePages;

    const targetPaperQty = paperGoodSheets + paperWasteSheets;
    const targetTonerQty = paperGoodImp + paperWastePages;

    const jobRowRes = await tx.query<{
      id: number;
      budget_approved_at: string | null;
      produced_good_qty: string;
      actual_material_cost: string;
    }>(
      `SELECT id, budget_approved_at::text, produced_good_qty::text, actual_material_cost::text
         FROM printing_jobs
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [companyId, jobId]
    );
    if (jobRowRes.rows.length === 0) {
      throw new AccountingError(409, `Linked production job ${jobId} not found`, 'EXAM_PRODUCTION_JOB_MISSING');
    }
    const jobRow = jobRowRes.rows[0];
    if (!jobRow.budget_approved_at) {
      await approveJobBudget(tx, companyId, actor, jobId);
    }

    const reqsRes = await tx.query<{
      id: number;
      raw_material_item_id: number;
      material_role: string;
      issued_usage_qty: string;
      reserved_usage_qty: string;
      actual_good_usage_qty: string;
      waste_usage_qty: string;
      issued_avg_unit_cost: string;
    }>(
      `SELECT id, raw_material_item_id, material_role,
              issued_usage_qty::text, reserved_usage_qty::text,
              actual_good_usage_qty::text, waste_usage_qty::text,
              issued_avg_unit_cost::text
         FROM job_material_requirements
        WHERE company_id = $1 AND printing_job_id = $2
        ORDER BY id ASC
        FOR UPDATE`,
      [companyId, jobId]
    );

    const paperReq = reqsRes.rows.find(r => r.material_role === 'paper' || Number(r.raw_material_item_id) === Number(p.raw_paper_item_id));
    const tonerReq = reqsRes.rows.find(r => r.material_role === 'toner' || Number(r.raw_material_item_id) === Number(p.raw_toner_item_id));

    const issueLines: Array<{ requirementId: number; issueUsageQty: string }> = [];
    const returnLines: Array<{ requirementId: number; returnUsageQty: string }> = [];

    if (paperReq) {
      const prevPaperIssued6 = parseDecimal6(paperReq.issued_usage_qty);
      const targetPaper6 = parseDecimal6(targetPaperQty);
      if (targetPaper6 > prevPaperIssued6) {
        issueLines.push({ requirementId: Number(paperReq.id), issueUsageQty: formatDecimal6(targetPaper6 - prevPaperIssued6) });
      } else if (prevPaperIssued6 > targetPaper6) {
        returnLines.push({ requirementId: Number(paperReq.id), returnUsageQty: formatDecimal6(prevPaperIssued6 - targetPaper6) });
      }
    }
    if (tonerReq) {
      const prevTonerIssued6 = parseDecimal6(tonerReq.issued_usage_qty);
      const targetToner6 = parseDecimal6(targetTonerQty);
      if (targetToner6 > prevTonerIssued6) {
        issueLines.push({ requirementId: Number(tonerReq.id), issueUsageQty: formatDecimal6(targetToner6 - prevTonerIssued6) });
      } else if (prevTonerIssued6 > targetToner6) {
        returnLines.push({ requirementId: Number(tonerReq.id), returnUsageQty: formatDecimal6(prevTonerIssued6 - targetToner6) });
      }
    }

    let journalTxnId: number | null = null;
    if (issueLines.length > 0) {
      const issued = await issueJobMaterials(tx, companyId, actor, jobId, {
        issueDate: today,
        lines: issueLines,
        idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:issue:${jobId}` : `exam-class-issue-${batchId}-${jobId}-${Date.now()}`,
      });
      journalTxnId = issued.journalTxnId;
    }
    if (returnLines.length > 0) {
      await returnUnusedMaterials(tx, companyId, actor, jobId, {
        returnDate: today,
        lines: returnLines,
        idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:return:${jobId}` : `exam-class-return-${batchId}-${jobId}-${Date.now()}`,
      });
    }

    // Release any leftover material reservation if actual issued < originally reserved.
    for (const req of reqsRes.rows) {
      const curReq = await tx.query<{ reserved_usage_qty: string; raw_material_item_id: number }>(
        `SELECT reserved_usage_qty::text, raw_material_item_id FROM job_material_requirements WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, Number(req.id)]
      );
      const leftoverRes6 = parseDecimal6(curReq.rows[0]?.reserved_usage_qty ?? 0);
      if (leftoverRes6 > 0n) {
        await tx.query(
          `UPDATE job_material_requirements SET reserved_usage_qty = 0 WHERE company_id = $1 AND id = $2`,
          [companyId, Number(req.id)]
        );
        await tx.query(
          `UPDATE inventory_items
              SET reserved_qty = GREATEST(0, COALESCE(reserved_qty, 0) - $3::NUMERIC(19,6))
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(curReq.rows[0].raw_material_item_id), formatDecimal6(leftoverRes6)]
        );
      }
    }

    // Record exact good consumption and wastage on job material requirements.
    const consumptionLines: Array<{
      requirementId: number;
      actualGoodUsageQty: number;
      wasteUsageQty: number;
      wasteReason?: string | null;
    }> = [];
    if (paperReq) {
      const deltaGood = Math.max(0, paperGoodSheets - Number(paperReq.actual_good_usage_qty || 0));
      const deltaWaste = Math.max(0, paperWasteSheets - Number(paperReq.waste_usage_qty || 0));
      if (deltaGood > 0 || deltaWaste > 0) {
        consumptionLines.push({
          requirementId: Number(paperReq.id),
          actualGoodUsageQty: deltaGood,
          wasteUsageQty: deltaWaste,
          wasteReason: paperWasteSheets > 0 ? 'Examination class production paper wastage' : null,
        });
      }
    }
    if (tonerReq) {
      const deltaGood = Math.max(0, paperGoodImp - Number(tonerReq.actual_good_usage_qty || 0));
      const deltaWaste = Math.max(0, paperWastePages - Number(tonerReq.waste_usage_qty || 0));
      if (deltaGood > 0 || deltaWaste > 0) {
        consumptionLines.push({
          requirementId: Number(tonerReq.id),
          actualGoodUsageQty: deltaGood,
          wasteUsageQty: deltaWaste,
          wasteReason: paperWastePages > 0 ? 'Examination class production printed page wastage' : null,
        });
      }
    }
    if (consumptionLines.length > 0) {
      await recordMaterialConsumptionAndWaste(tx, companyId, actor, jobId, {
        lines: consumptionLines,
        idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:consume:${jobId}` : `exam-class-consume-${batchId}-${jobId}-${Date.now()}`,
      });
    }

    // Record press operation & QC inspection if not already produced.
    const freshJobRes = await tx.query<{ produced_good_qty: string; actual_material_cost: string }>(
      `SELECT produced_good_qty::text, actual_material_cost::text
         FROM printing_jobs WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, jobId]
    );
    const freshJob = freshJobRes.rows[0];
    if (Number(freshJob.produced_good_qty) <= 0) {
      await recordProductionOperation(tx, companyId, actor, jobId, {
        stage: 'press_run',
        producedQtyAdded: productionCopies,
        goodSheets: paperGoodSheets,
        spoilageSheets: paperWasteSheets,
        impressionsRun: targetTonerQty,
        operationDate: today,
        notes: input.notes ?? `Examination class production completed (${batch.class_name})`,
      });
    }
    await recordQualityInspection(tx, companyId, actor, jobId, {
      sampleSize: productionCopies,
      defectCount: 0,
      registrationOk: true,
      printDensityOk: true,
      bindingOk: true,
      disposition: 'approved',
      approvedQty: productionCopies,
      notes: input.notes ?? `Exact actuals verified (${actualPagesPerLearner} pp, ${actualSheetsPerLearner} shts/learner)`,
    });

    // Compute exact FIFO-backed paper & toner cost aligned with job.actual_material_cost (WIP).
    const freshReqs = await tx.query<{
      material_role: string;
      issued_usage_qty: string;
      issued_avg_unit_cost: string;
    }>(
      `SELECT material_role, issued_usage_qty::text, issued_avg_unit_cost::text
         FROM job_material_requirements
        WHERE company_id = $1 AND printing_job_id = $2`,
      [companyId, jobId]
    );
    const fp = freshReqs.rows.find(r => r.material_role === 'paper');
    const ft = freshReqs.rows.find(r => r.material_role === 'toner');
    const jobActualMat4 = parseDecimal4(freshJob.actual_material_cost);
    const { roundingMode: jobRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
    const rawPaperCost4 = fp
      ? divRoundBigInt(parseDecimal6(fp.issued_usage_qty) * parseDecimal6(fp.issued_avg_unit_cost), 100000000n, jobRoundingMode)
      : 0n;
    const paperCost4 = rawPaperCost4 > jobActualMat4 ? jobActualMat4 : rawPaperCost4;
    const tonerCost4 = jobActualMat4 - paperCost4;

    await tx.query(
      `UPDATE printing_jobs
          SET pages = $3,
              sheets_used = $4::NUMERIC(19,6),
              impressions_used = $5::NUMERIC(19,6),
              paper_cost = $6::NUMERIC(19,4),
              toner_cost = $7::NUMERIC(19,4),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, jobId, actualPagesPerLearner, targetPaperQty, targetTonerQty, formatDecimal4(paperCost4), formatDecimal4(tonerCost4)]
    );

    const acceptedLearnerQty = Math.max(0, productionCopies - teacherCopies);
    const effectivePagesPerPaper = paperCount === 1 ? actualPagesPerLearner : Math.max(1, Math.round(paperGoodImp / Math.max(1, productionCopies)));
    const effectiveSheetsPerPaper = paperCount === 1 ? actualSheetsPerLearner : Math.max(1, Math.round(paperGoodSheets / Math.max(1, productionCopies)));

    await tx.query(
      `UPDATE exam_papers
          SET pages = $3,
              sheets_per_learner = COALESCE(sheets_per_learner, $4),
              actual_pages_per_learner = $3,
              actual_sheets_per_learner = $4,
              sheets_used = $5::NUMERIC(19,6),
              impressions_used = $6::NUMERIC(19,6),
              waste_sheets = $7::NUMERIC(19,6),
              waste_pages = $8::NUMERIC(19,6),
              paper_cost = $9::NUMERIC(19,4),
              toner_cost = $10::NUMERIC(19,4),
              cost_status = 'authoritative',
              cost_warnings = '[]'::jsonb,
              status = 'completed',
              qc_status = 'passed',
              qc_approved_copies = $11,
              good_copies = $11,
              spoiled_copies = 0,
              accepted_learner_quantity = $12,
              billable_quantity = $12,
              started_at = COALESCE(started_at, NOW()),
              completed_at = COALESCE(completed_at, NOW()),
              qc_notes = COALESCE($13, qc_notes),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        Number(p.id),
        effectivePagesPerPaper,
        effectiveSheetsPerPaper,
        targetPaperQty,
        targetTonerQty,
        paperWasteSheets,
        paperWastePages,
        formatDecimal4(paperCost4),
        formatDecimal4(tonerCost4),
        productionCopies,
        acceptedLearnerQty,
        input.notes?.trim() || null,
      ]
    );

    await insertExamPaperEvent(tx, {
      companyId,
      batchId,
      paperId: Number(p.id),
      eventType: 'production_completed',
      fromStatus: p.status,
      toStatus: 'completed',
      actorUserId: actor.userId,
      reason: input.notes?.trim() || 'Class production completed with exact paper, toner and wastage inventory deduction',
      quantityDelta: productionCopies,
      journalTxnId,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:event:${p.id}` : null,
      metadata: {
        actualPagesPerLearner: effectivePagesPerPaper,
        actualSheetsPerLearner: effectiveSheetsPerPaper,
        goodSheets: paperGoodSheets,
        wastageSheets: paperWasteSheets,
        totalSheetsDeducted: targetPaperQty,
        goodPrintedPages: paperGoodImp,
        wastagePrintedPages: paperWastePages,
        totalImpressionsDeducted: targetTonerQty,
        paperCost: toMoneyNumber(paperCost4),
        tonerCost: toMoneyNumber(tonerCost4),
        totalMaterialCost: toMoneyNumber(jobActualMat4),
      },
    });

    totalGoodSheetsClass += paperGoodSheets;
    totalGoodPagesClass += paperGoodImp;
    totalDeductedSheetsClass += targetPaperQty;
    totalDeductedPagesClass += targetTonerQty;
    totalPaperCostClass4 += paperCost4;
    totalTonerCostClass4 += tonerCost4;
    updatedPaperIds.push(Number(p.id));
  }

  await tx.query(
    `UPDATE exam_assessment_batches
        SET status = 'completed',
            total_paper_cost = COALESCE((SELECT SUM(paper_cost) FROM exam_papers WHERE company_id = $1 AND batch_id = $2), 0),
            total_toner_cost = COALESCE((SELECT SUM(toner_cost) FROM exam_papers WHERE company_id = $1 AND batch_id = $2), 0)
      WHERE company_id = $1 AND id = $2`,
    [companyId, batchId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_CLASS_PRODUCTION_COMPLETED',
    tableName: 'exam_assessment_batches',
    recordId: batchId,
    newValues: {
      className: batch.class_name,
      actualPagesPerLearner,
      actualSheetsPerLearner,
      wastageSheets,
      wastagePrintedPages,
      totalGoodSheets: totalGoodSheetsClass,
      totalDeductedSheets: totalDeductedSheetsClass,
      totalGoodPrintedPages: totalGoodPagesClass,
      totalDeductedPrintedPages: totalDeductedPagesClass,
      paperCost: toMoneyNumber(totalPaperCostClass4),
      tonerCost: toMoneyNumber(totalTonerCostClass4),
      paperIds: updatedPaperIds,
    },
  });

  const result = {
    batchId,
    className: batch.class_name,
    actualPagesPerLearner,
    actualSheetsPerLearner,
    wastageSheets,
    wastagePrintedPages,
    totalGoodSheets: totalGoodSheetsClass,
    totalDeductedSheets: totalDeductedSheetsClass,
    totalGoodPrintedPages: totalGoodPagesClass,
    totalDeductedPrintedPages: totalDeductedPagesClass,
    paperCost: toMoneyNumber(totalPaperCostClass4),
    tonerCost: toMoneyNumber(totalTonerCostClass4),
    totalMaterialCost: toMoneyNumber(totalPaperCostClass4 + totalTonerCostClass4),
    paperIds: updatedPaperIds,
  };

  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 200, { result });
  return result;
}

/**
 * Controlled examination cancellation. Completed/delivered/invoiced papers are
 * never hard-deleted: they require a credit-note/reversal workflow. Before that
 * point the linked production job releases reservations, returns unused
 * material and writes off non-recoverable WIP through the existing production
 * service, and the cancellation is recorded as an append-only event.
 */
export async function cancelExamPaper(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paperId: number,
  input: { reason: string; returnUnusedMaterials?: boolean }
) {
  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'Cancellation reason is required', 'REASON_REQUIRED');
  }
  const res = await tx.query<{
    id: number;
    batch_id: number;
    job_number: string;
    status: string;
    production_job_id: number | null;
  }>(
    `SELECT id, batch_id, job_number, status, production_job_id
       FROM exam_papers
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, paperId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const paper = res.rows[0];
  if (paper.status === 'cancelled') {
    throw new AccountingError(409, 'Examination paper is already cancelled', 'EXAM_PAPER_ALREADY_CANCELLED');
  }
  if (['delivered', 'invoiced', 'dispatched'].includes(paper.status)) {
    throw new AccountingError(
      409,
      `${paper.status} examination papers cannot be cancelled; use a credit-note or reversal workflow`,
      'EXAM_PAPER_NOT_CANCELLABLE'
    );
  }

  if (paper.production_job_id) {
    await cancelPrintingJob(tx, companyId, actor, Number(paper.production_job_id), {
      reason: `Examination cancellation ${paper.job_number}: ${reason}`,
      returnUnusedMaterials: input.returnUnusedMaterials !== false,
    });
  }

  await tx.query(
    `UPDATE exam_papers
        SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $3,
            cancellation_reason = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, paperId, actor.userId, reason]
  );

  await insertExamPaperEvent(tx, {
    companyId,
    batchId: Number(paper.batch_id),
    paperId,
    eventType: 'cancelled',
    fromStatus: paper.status,
    toStatus: 'cancelled',
    actorUserId: actor.userId,
    reason,
    metadata: { productionJobId: paper.production_job_id ?? null },
  });

  // Cancel the batch header once no live paper remains.
  await tx.query(
    `UPDATE exam_assessment_batches b
        SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $3,
            cancellation_reason = $4
      WHERE b.company_id = $1 AND b.id = $2
        AND NOT EXISTS (
          SELECT 1 FROM exam_papers p
           WHERE p.company_id = b.company_id AND p.batch_id = b.id
             AND p.status <> 'cancelled'
        )`,
    [companyId, Number(paper.batch_id), actor.userId, reason]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_PAPER_CANCELLED',
    tableName: 'exam_papers',
    recordId: paperId,
    oldValues: { status: paper.status },
    newValues: { status: 'cancelled', reason, productionJobId: paper.production_job_id ?? null },
  });

  return { paperId, jobNumber: paper.job_number, status: 'cancelled' };
}

/**
 * Controlled reprint. Creates a new production record in the same batch linked
 * to its parent. The original paper, its costs and its invoice stay untouched.
 */
export async function createExamReprint(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paperId: number,
  input: { reason: string; copies?: number; productionDate?: string | null; idempotencyKey?: string | null }
) {
  const route = 'exam_reprint';
  const claim = await claimPrintingIdempotency(
    tx,
    companyId,
    route,
    input.idempotencyKey,
    actor.userId,
    { paperId, ...input }
  );
  if (claim.replay) return claim.replay.body.reprint;

  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'reprintReason is required for a controlled reprint', 'REASON_REQUIRED');
  }
  const res = await tx.query<{
    id: number;
    batch_id: number;
    job_number: string;
    subject_name: string;
    pages: number;
    copies: number;
    paper_spec_id: number | null;
    raw_paper_item_id: number;
    raw_toner_item_id: number;
    print_side: string;
    binding_type: string;
    paper_size: string;
    printing_item_id: number | null;
    machine_id: number | null;
    production_version: number;
    status: string;
    school_customer_id: number;
    assessment_name: string;
    class_name: string;
    assessment_number: number | null;
    contract_id: number | null;
  }>(
    `SELECT p.id, p.batch_id, p.job_number, p.subject_name, p.pages, p.copies,
            p.paper_spec_id, p.raw_paper_item_id, p.raw_toner_item_id,
            p.print_side, p.binding_type, p.paper_size, p.printing_item_id,
            p.machine_id, p.production_version, p.status,
            b.school_customer_id, b.assessment_name, b.class_name,
            b.assessment_number, b.contract_id
       FROM exam_papers p
       JOIN exam_assessment_batches b
         ON b.company_id = p.company_id AND b.id = p.batch_id
      WHERE p.company_id = $1 AND p.id = $2
      FOR UPDATE OF p`,
    [companyId, paperId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const parent = res.rows[0];
  if (parent.status === 'cancelled') {
    throw new AccountingError(409, 'A cancelled examination paper cannot be reprinted', 'EXAM_PAPER_CANCELLED');
  }
  if (!['printing', 'qc_hold', 'qc_passed', 'completed', 'packed', 'dispatched', 'delivered', 'invoiced'].includes(parent.status)) {
    throw new AccountingError(
      409,
      `A reprint can only be raised after production has started (current: ${parent.status})`,
      'EXAM_REPRINT_NOT_ELIGIBLE'
    );
  }

  const copies = input.copies != null ? Number(input.copies) : Number(parent.copies);
  if (!Number.isInteger(copies) || copies <= 0) {
    throw new AccountingError(400, 'copies must be a positive integer', 'INVALID_PAPER_QUANTITY');
  }
  const productionDate = input.productionDate
    ? assertIsoDate(input.productionDate, 'productionDate')
    : new Date().toISOString().slice(0, 10);
  const jobNumber = await nextPrintingNumber(tx, companyId, 'exam_paper', 'EXM-', 4);
  const productionVersion = Number(parent.production_version || 1) + 1;

  // D3: reprints do not automatically grant teacher copies; they are replacements/additional production.
  const teacherCopies = 0;
  const plannedQty = copies;
  const billableQty = copies;

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO exam_papers (
       company_id, batch_id, job_number, subject_name, pages, copies,
       teacher_copies, planned_production_quantity, billable_quantity,
       raw_paper_item_id, raw_toner_item_id, paper_spec_id, print_side, binding_type,
       sheets_used, impressions_used, paper_cost, toner_cost, status, production_date,
       notes, paper_size, printing_item_id, machine_id, created_by, queued_at,
       cost_status, cost_warnings, reprint_of_paper_id, reprint_reason, production_version
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               0, 0, 0, 0, 'queued', $15::DATE, $16, $17, $18, $19, $20, NOW(),
               'estimated', '[]'::jsonb, $21, $22, $23)
     RETURNING id`,
    [
      companyId,
      Number(parent.batch_id),
      jobNumber,
      parent.subject_name,
      Number(parent.pages),
      copies,
      teacherCopies,
      plannedQty,
      billableQty,
      Number(parent.raw_paper_item_id),
      Number(parent.raw_toner_item_id),
      parent.paper_spec_id != null ? Number(parent.paper_spec_id) : null,
      parent.print_side,
      parent.binding_type,
      productionDate,
      `Controlled reprint of ${parent.job_number}: ${reason}`,
      parent.paper_size,
      parent.printing_item_id != null ? Number(parent.printing_item_id) : null,
      parent.machine_id != null ? Number(parent.machine_id) : null,
      actor.userId,
      paperId,
      reason,
      productionVersion,
    ]
  );
  const newPaperId = Number(ins.rows[0].id);

  const job = await createExamProductionJob(tx, companyId, actor, {
    schoolCustomerId: Number(parent.school_customer_id),
    customerName: String(parent.assessment_name),
    assessmentName: parent.assessment_name,
    className: parent.class_name,
    paper: {
      subjectName: parent.subject_name,
      pages: Number(parent.pages),
      copies,
      rawPaperItemId: Number(parent.raw_paper_item_id),
      rawTonerItemId: Number(parent.raw_toner_item_id),
      printSide: parent.print_side === 'Single-Sided' ? 'Single-Sided' : 'Duplex',
      paperSize: parent.paper_size,
      productionDate,
      machineId: parent.machine_id != null ? Number(parent.machine_id) : undefined,
      notes: `Reprint of ${parent.job_number}: ${reason}`,
    },
    subjectName: `${parent.subject_name} (Reprint)`,
    pages: Number(parent.pages),
    copies,
    printSide: parent.print_side === 'Single-Sided' ? 'Single-Sided' : 'Duplex',
    productionDate,
    idempotencyKey: input.idempotencyKey ?? null,
  });

  const costStatus = job.impressionsUsed > 0 && job.tonerCost <= 0 ? 'unavailable' : 'estimated';
  const costWarnings =
    costStatus === 'unavailable'
      ? JSON.stringify([
          'Toner cost could not be established from a rated yield or material specification; review before invoicing.',
        ])
      : '[]';

  await tx.query(
    `UPDATE exam_papers
        SET production_job_id = $3,
            sheets_used = $4::NUMERIC(19,6),
            impressions_used = $5::NUMERIC(19,6),
            paper_cost = $6::NUMERIC(19,4),
            toner_cost = $7::NUMERIC(19,4),
            cost_status = $8,
            cost_warnings = $9::jsonb
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      newPaperId,
      Number(job.id),
      job.sheetsUsed,
      job.impressionsUsed,
      job.paperCost,
      job.tonerCost,
      costStatus,
      costWarnings,
    ]
  );
  await tx.query(
    `UPDATE printing_jobs SET exam_paper_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, Number(job.id), newPaperId]
  );
  await tx.query(
    `UPDATE exam_assessment_batches
        SET total_paper_cost = COALESCE((SELECT SUM(paper_cost) FROM exam_papers
              WHERE company_id = $1 AND batch_id = $2), 0),
            total_toner_cost = COALESCE((SELECT SUM(toner_cost) FROM exam_papers
              WHERE company_id = $1 AND batch_id = $2), 0)
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(parent.batch_id)]
  );

  await insertExamPaperEvent(tx, {
    companyId,
    batchId: Number(parent.batch_id),
    paperId: newPaperId,
    eventType: 'reprinted',
    fromStatus: null,
    toStatus: 'queued',
    actorUserId: actor.userId,
    reason,
    idempotencyKey: input.idempotencyKey
      ? `${input.idempotencyKey}:reprint:${newPaperId}`
      : null,
    metadata: { parentPaperId: paperId, parentJobNumber: parent.job_number, productionVersion },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_PAPER_REPRINTED',
    tableName: 'exam_papers',
    recordId: newPaperId,
    newValues: {
      parentPaperId: paperId,
      parentJobNumber: parent.job_number,
      jobNumber,
      productionVersion,
      reason,
      copies,
    },
  });

  const out = {
    paperId: newPaperId,
    jobNumber,
    subjectName: parent.subject_name,
    batchId: Number(parent.batch_id),
    reprintOfPaperId: paperId,
    productionJobId: Number(job.id),
    productionVersion,
    status: 'queued',
  };
  await completePrintingIdempotency(tx, companyId, route, input.idempotencyKey, 201, { reprint: out });
  return out;
}

/** Append-only examination production timeline for one paper. */
export async function listExamPaperEvents(tx: Transaction, companyId: number, paperId: number) {
  const paper = await tx.query<{ id: number }>(
    `SELECT id FROM exam_papers WHERE company_id = $1 AND id = $2`,
    [companyId, paperId]
  );
  if (paper.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const res = await tx.query<any>(
    `SELECT id, event_type, from_status, to_status, actor_user_id, reason,
            quantity_delta::text, inventory_txn_id, journal_txn_id, invoice_id,
            idempotency_key, metadata, created_at::text
       FROM exam_paper_events
      WHERE company_id = $1 AND paper_id = $2
      ORDER BY id ASC`,
    [companyId, paperId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    eventType: r.event_type,
    fromStatus: r.from_status ?? undefined,
    toStatus: r.to_status ?? undefined,
    actorUserId: r.actor_user_id != null ? Number(r.actor_user_id) : undefined,
    reason: r.reason ?? undefined,
    quantityDelta: r.quantity_delta != null ? toNum(r.quantity_delta) : undefined,
    inventoryTxnId: r.inventory_txn_id != null ? Number(r.inventory_txn_id) : undefined,
    journalTxnId: r.journal_txn_id != null ? Number(r.journal_txn_id) : undefined,
    invoiceId: r.invoice_id != null ? Number(r.invoice_id) : undefined,
    idempotencyKey: r.idempotency_key ?? undefined,
    metadata: r.metadata ?? {},
    createdAt: r.created_at,
  }));
}

/** Batch register for the examination workspace. */
export async function listExamBatches(
  tx: Transaction,
  companyId: number,
  filters: { status?: string | null; schoolCustomerId?: number | null } = {}
) {
  const params: unknown[] = [companyId];
  let where = `b.company_id = $1`;
  if (filters.status) {
    params.push(filters.status);
    where += ` AND b.status = $${params.length}`;
  }
  if (filters.schoolCustomerId) {
    params.push(Number(filters.schoolCustomerId));
    where += ` AND b.school_customer_id = $${params.length}`;
  }
  const res = await tx.query<any>(
    `SELECT b.id, b.assessment_name, b.class_name, b.learners_count,
            b.price_per_learner::text, b.class_revenue::text,
            b.contract_id, b.assessment_number, b.status,
            b.due_date::text AS due_date, b.priority,
            b.total_paper_cost::text, b.total_toner_cost::text, b.invoice_id,
            b.spec_frozen, b.spec_version, b.spec_hash, b.spec_approved_at::text,
            b.school_customer_id, b.exam_batch_group_id, c.company_name,
            COUNT(p.id)::int AS paper_count,
            COUNT(p.id) FILTER (WHERE p.status = 'invoiced')::int AS invoiced_papers,
            COUNT(p.id) FILTER (WHERE p.status = 'delivered')::int AS delivered_papers,
            COUNT(p.id) FILTER (WHERE p.status = 'cancelled')::int AS cancelled_papers,
            COALESCE(SUM(p.good_copies), 0)::int AS good_copies,
            COALESCE(SUM(p.spoiled_copies), 0)::int AS spoiled_copies
       FROM exam_assessment_batches b
       JOIN customers c ON c.company_id = b.company_id AND c.id = b.school_customer_id
       LEFT JOIN exam_papers p ON p.company_id = b.company_id AND p.batch_id = b.id
      WHERE ${where}
      GROUP BY b.id, c.company_name
      ORDER BY b.id DESC`,
    params
  );
  return res.rows.map(r => ({
    backendId: Number(r.id),
    assessmentName: r.assessment_name,
    className: r.class_name,
    schoolCustomerId: String(r.school_customer_id),
    schoolName: r.company_name,
    learnersCount: Number(r.learners_count),
    pricePerLearner: toNum(r.price_per_learner),
    classRevenue: toNum(r.class_revenue),
    contractId: r.contract_id != null ? String(r.contract_id) : undefined,
    assessmentNumber: r.assessment_number != null ? Number(r.assessment_number) : undefined,
    status: r.status,
    dueDate: r.due_date ?? undefined,
    priority: r.priority,
    totalPaperCost: toNum(r.total_paper_cost),
    totalTonerCost: toNum(r.total_toner_cost),
    invoiceId: r.invoice_id != null ? Number(r.invoice_id) : undefined,
    examBatchGroupId: r.exam_batch_group_id != null ? Number(r.exam_batch_group_id) : null,
    specFrozen: Boolean(r.spec_frozen),
    specVersion: Number(r.spec_version),
    specHash: r.spec_hash ?? undefined,
    specApprovedAt: r.spec_approved_at ?? undefined,
    paperCount: Number(r.paper_count),
    invoicedPapers: Number(r.invoiced_papers),
    deliveredPapers: Number(r.delivered_papers),
    cancelledPapers: Number(r.cancelled_papers),
    goodCopies: Number(r.good_copies),
    spoiledCopies: Number(r.spoiled_copies),
  }));
}

/**
 * Freeze the approved production specification for a batch. The hash is
 * computed from the current paper specifications so any later change can be
 * proven to differ from what was approved.
 */
export async function approveExamBatchSpecification(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  batchId: number,
  input: { notes?: string | null } = {}
) {
  const batch = await tx.query<any>(
    `SELECT id, spec_version, spec_frozen, spec_hash, assessment_name, class_name
       FROM exam_assessment_batches
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, batchId]
  );
  if (batch.rows.length === 0) {
    throw new AccountingError(404, 'Examination batch not found in active company', 'EXAM_BATCH_NOT_FOUND');
  }
  const row = batch.rows[0];
  if (row.spec_frozen) {
    return {
      batchId,
      specFrozen: true,
      specVersion: Number(row.spec_version),
      specHash: row.spec_hash,
      idempotentReplay: true,
    };
  }
  const papers = await tx.query<any>(
    `SELECT id, subject_name, pages, copies,
            teacher_copies, planned_production_quantity, billable_quantity,
            paper_size, print_side, binding_type,
            raw_paper_item_id, raw_toner_item_id, printing_item_id
       FROM exam_papers
      WHERE company_id = $1 AND batch_id = $2
      ORDER BY id ASC`,
    [companyId, batchId]
  );
  if (papers.rows.length === 0) {
    throw new AccountingError(400, 'An examination batch without papers cannot be approved', 'NO_PAPERS');
  }
  const spec = papers.rows.map(p => ({
    subjectName: p.subject_name,
    pages: Number(p.pages),
    copies: Number(p.copies),
    teacherCopies: p.teacher_copies != null ? Number(p.teacher_copies) : 2,
    plannedProductionQuantity: p.planned_production_quantity != null ? Number(p.planned_production_quantity) : Number(p.copies) + 2,
    billableQuantity: p.billable_quantity != null ? Number(p.billable_quantity) : Number(p.copies),
    paperSize: p.paper_size,
    printSide: p.print_side,
    bindingType: p.binding_type,
    rawPaperItemId: Number(p.raw_paper_item_id),
    rawTonerItemId: Number(p.raw_toner_item_id),
    printingItemId: p.printing_item_id != null ? Number(p.printing_item_id) : null,
  }));
  const specHash = crypto.createHash('sha256').update(stableStringify(spec)).digest('hex');
  const nextVersion = Number(row.spec_version) + 1;

  await tx.query(
    `UPDATE exam_assessment_batches
        SET spec_frozen = TRUE, spec_version = $3, spec_hash = $4,
            spec_approved_at = NOW(), spec_approved_by = $5
      WHERE company_id = $1 AND id = $2`,
    [companyId, batchId, nextVersion, specHash, actor.userId]
  );

  for (const p of papers.rows) {
    await insertExamPaperEvent(tx, {
      companyId,
      batchId,
      paperId: Number(p.id),
      eventType: 'spec_approved',
      fromStatus: null,
      toStatus: null,
      actorUserId: actor.userId,
      reason: input.notes ?? 'Production specification approved and frozen',
      metadata: { specHash, specVersion: nextVersion },
    });
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_SPEC_APPROVED',
    tableName: 'exam_assessment_batches',
    recordId: batchId,
    newValues: { specHash, specVersion: nextVersion, notes: input.notes ?? null },
  });

  return { batchId, specFrozen: true, specVersion: nextVersion, specHash, idempotentReplay: false };
}

/**
 * Examination reconciliation over authoritative records only. Every check is
 * read-only and reports the exact figure so a discrepancy is never hidden.
 */
export async function getExaminationReconciliation(tx: Transaction, companyId: number) {
  const scalar = async (sql: string, params: unknown[] = [companyId]) => {
    const r = await tx.query<{ value: string }>(sql, params);
    return toNum(r.rows[0]?.value ?? 0);
  };

  const invoicedWithoutDelivery = await scalar(
    `SELECT COUNT(*)::text AS value FROM exam_papers
      WHERE company_id = $1 AND status = 'invoiced' AND delivered_at IS NULL`
  );
  const deliveredWithoutLink = await scalar(
    `SELECT COUNT(*)::text AS value
       FROM exam_papers p
       LEFT JOIN exam_paper_invoice_links l
         ON l.company_id = p.company_id AND l.paper_id = p.id
      WHERE p.company_id = $1 AND p.status = 'delivered' AND l.id IS NULL`
  );
  const duplicateLinks = await scalar(
    `SELECT COUNT(*)::text AS value FROM (
       SELECT paper_id FROM exam_paper_invoice_links
        WHERE company_id = $1 GROUP BY paper_id HAVING COUNT(*) > 1
     ) x`
  );
  const unverifiedCosts = await scalar(
    `SELECT COUNT(*)::text AS value FROM exam_papers
      WHERE company_id = $1 AND cost_status IN ('legacy_unverified', 'unavailable')`
  );
  const overConsumed = await scalar(
    `SELECT COUNT(*)::text AS value FROM job_material_requirements
      WHERE company_id = $1
        AND (actual_good_usage_qty + waste_usage_qty + returned_usage_qty) > issued_usage_qty`
  );
  const negativeStock = await scalar(
    `SELECT COUNT(*)::text AS value FROM inventory_items
      WHERE company_id = $1 AND item_type = 'raw_material' AND (on_hand < 0 OR reserved_qty < 0)`
  );
  const wipRow = await tx.query<{ accumulated: string; relieved: string }>(
    `SELECT COALESCE(SUM(wip_cost_accumulated), 0)::text AS accumulated,
            COALESCE(SUM(wip_cost_relieved), 0)::text AS relieved
       FROM printing_jobs
      WHERE company_id = $1 AND job_type = 'exam_paper'`,
    [companyId]
  );
  const wipAccumulated4 = parseDecimal4(wipRow.rows[0]?.accumulated ?? 0);
  const wipRelieved4 = parseDecimal4(wipRow.rows[0]?.relieved ?? 0);
  const negativeWip = wipRelieved4 > wipAccumulated4;
  const batchCostMismatch = await scalar(
    `SELECT COUNT(*)::text AS value FROM exam_assessment_batches b
      WHERE b.company_id = $1
        AND (
          b.total_paper_cost <> COALESCE((SELECT SUM(p.paper_cost) FROM exam_papers p
             WHERE p.company_id = b.company_id AND p.batch_id = b.id), 0)
          OR b.total_toner_cost <> COALESCE((SELECT SUM(p.toner_cost) FROM exam_papers p
             WHERE p.company_id = b.company_id AND p.batch_id = b.id), 0)
        )`
  );
  const frozenSpecs = await scalar(
    `SELECT COUNT(*)::text AS value FROM exam_assessment_batches
      WHERE company_id = $1 AND spec_frozen = TRUE`
  );
  const activeBatches = await scalar(
    `SELECT COUNT(*)::text AS value FROM exam_assessment_batches WHERE company_id = $1`
  );

  const checks = [
    {
      key: 'invoiced_without_delivery',
      label: 'Invoiced papers without a delivery timestamp',
      value: invoicedWithoutDelivery,
      expected: 0,
      status: invoicedWithoutDelivery === 0 ? 'ok' : 'critical',
    },
    {
      key: 'delivered_without_invoice_link',
      label: 'Delivered papers with no invoice link',
      value: deliveredWithoutLink,
      expected: 0,
      status: 'ok',
      informational: true,
    },
    {
      key: 'duplicate_invoice_links',
      label: 'Papers linked to more than one invoice',
      value: duplicateLinks,
      expected: 0,
      status: duplicateLinks === 0 ? 'ok' : 'critical',
    },
    {
      key: 'over_consumed_materials',
      label: 'Material requirements consuming more than issued',
      value: overConsumed,
      expected: 0,
      status: overConsumed === 0 ? 'ok' : 'critical',
    },
    {
      key: 'negative_raw_material_stock',
      label: 'Raw material items with negative on-hand or reserved quantity',
      value: negativeStock,
      expected: 0,
      status: negativeStock === 0 ? 'ok' : 'critical',
    },
    {
      key: 'negative_exam_wip',
      label: 'Examination WIP relieved above accumulated cost',
      value: negativeWip ? 1 : 0,
      expected: 0,
      status: negativeWip ? 'critical' : 'ok',
      detail: {
        wipAccumulated: toMoneyNumber(wipAccumulated4),
        wipRelieved: toMoneyNumber(wipRelieved4),
      },
    },
    {
      key: 'batch_cost_mismatch',
      label: 'Batch cost totals not equal to their paper costs',
      value: batchCostMismatch,
      expected: 0,
      status: batchCostMismatch === 0 ? 'ok' : 'attention',
    },
    {
      key: 'unverified_production_costs',
      label: 'Papers with unavailable or legacy-unverified production cost',
      value: unverifiedCosts,
      expected: 0,
      status: unverifiedCosts === 0 ? 'ok' : 'attention',
      informational: true,
    },
    {
      key: 'frozen_spec_coverage',
      label: 'Batches with a frozen approved production specification',
      value: frozenSpecs,
      expected: activeBatches,
      status: activeBatches > 0 && frozenSpecs < activeBatches ? 'attention' : 'ok',
      informational: true,
    },
  ];

  return {
    generatedAt: new Date().toISOString(),
    checks,
    criticalCount: checks.filter(c => c.status === 'critical').length,
    attentionCount: checks.filter(c => c.status === 'attention').length,
  };
}

export async function deliverExamPaper(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paperId: number,
  input: {
    dispatchDate?: string | null;
    recipientName?: string | null;
    driverName?: string | null;
    vehicleReg?: string | null;
    notes?: string | null;
    /**
     * When true, a paper that is already delivered returns its existing delivery
     * note instead of throwing. This makes batch-level delivery idempotent across
     * retries and crash recovery: a re-run reuses the original note and never
     * creates a duplicate (Decision 6 / delivery-integrity correction).
     */
    reuseExisting?: boolean;
  } = {}
) {
  const res = await tx.query<{
    id: number;
    batch_id: number;
    job_number: string;
    status: string;
    copies: number;
    good_copies: number;
    production_job_id: number | null;
    delivery_note_id: number | null;
    school_customer_id: number;
    assessment_name: string;
    class_name: string;
    subject_name: string;
  }>(
    `SELECT p.id, p.batch_id, p.job_number, p.status, p.copies, p.good_copies, p.production_job_id,
            p.delivery_note_id, b.school_customer_id, b.assessment_name, b.class_name, p.subject_name
       FROM exam_papers p
       JOIN exam_assessment_batches b
         ON b.company_id = p.company_id AND b.id = p.batch_id
      WHERE p.company_id = $1 AND p.id = $2
      FOR UPDATE OF p`,
    [companyId, paperId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const paper = res.rows[0];
  if (paper.delivery_note_id != null || paper.status === 'delivered' || paper.status === 'invoiced') {
    if (input.reuseExisting && paper.delivery_note_id != null) {
      // Idempotent replay: reuse the original delivery note. The note and its
      // exam-paper linkage were committed atomically in the original request,
      // so there is nothing to recreate and never a duplicate note.
      const existing = await tx.query<{
        id: number;
        delivery_number: string;
        customer_id: number;
        dispatch_date: string;
        status: string;
      }>(
        `SELECT id, delivery_number, customer_id, dispatch_date::text AS dispatch_date, status
           FROM delivery_notes
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(paper.delivery_note_id)]
      );
      const note = existing.rows[0];
      return {
        paperId,
        status: 'delivered',
        deliveryNote: note
          ? {
              id: Number(note.id),
              deliveryNumber: note.delivery_number,
              customerId: Number(note.customer_id),
              dispatchDate: note.dispatch_date,
              status: note.status,
              lines: [],
            }
          : null,
        reused: true,
      } as any;
    }
    throw new AccountingError(409, 'Examination paper has already been delivered', 'EXAM_PAPER_ALREADY_DELIVERED');
  }
  if (!['completed', 'qc_passed', 'packed', 'dispatched'].includes(paper.status)) {
    throw new AccountingError(
      409,
      `Examination paper must be completed and QC-approved before delivery (current: ${paper.status})`,
      'EXAM_PAPER_NOT_READY_FOR_DELIVERY'
    );
  }
  if (!paper.production_job_id) {
    throw new AccountingError(409, 'Examination paper has no linked production job to dispatch', 'EXAM_PRODUCTION_JOB_MISSING');
  }

  const dispatchDate = input.dispatchDate
    ? assertIsoDate(input.dispatchDate, 'dispatchDate')
    : new Date().toISOString().slice(0, 10);
  // Deliver only good (QC-approved) copies. A short delivery is legitimate and
  // must never claim the spoiled quantity was dispatched.
  const deliverQty =
    Number(paper.good_copies) > 0 ? Number(paper.good_copies) : Number(paper.copies);
  const note = await createDeliveryNote(tx, companyId, actor, {
    customerId: Number(paper.school_customer_id),
    dispatchDate,
    recipientName: input.recipientName ?? null,
    driverName: input.driverName ?? null,
    vehicleReg: input.vehicleReg ?? null,
    notes: input.notes ?? null,
    lines: [
      {
        printingJobId: Number(paper.production_job_id),
        quantityDispatched: deliverQty,
        description: `${paper.job_number} — ${paper.class_name} ${paper.subject_name}`,
      },
    ],
  });
  const deliveryNoteId = Number(note.deliveryNote.id);

  await tx.query(
    `UPDATE exam_papers
        SET status = 'delivered', delivered_at = NOW(),
            delivery_note_id = $3, good_copies = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, paperId, deliveryNoteId, deliverQty]
  );
  await insertExamPaperEvent(tx, {
    companyId,
    batchId: Number(paper.batch_id),
    paperId,
    eventType: 'delivered',
    fromStatus: paper.status,
    toStatus: 'delivered',
    actorUserId: actor.userId,
    reason: input.notes ?? null,
    quantityDelta: deliverQty,
    metadata: { deliveryNoteId, deliveryNumber: note.deliveryNote.deliveryNumber, shortDelivery: deliverQty < Number(paper.copies) },
  });
  await tx.query(
    `UPDATE exam_assessment_batches b
        SET status = 'delivered'
      WHERE b.company_id = $1 AND b.id = $2
        AND b.status IN ('scheduled', 'in_production')
        AND NOT EXISTS (
          SELECT 1 FROM exam_papers p
           WHERE p.company_id = b.company_id AND p.batch_id = b.id
             AND p.status NOT IN ('delivered', 'invoiced')
        )`,
    [companyId, Number(paper.batch_id)]
  );

  return { paperId, status: 'delivered', deliveryNote: note.deliveryNote };
}

/**
 * Link one or more delivered examination papers to an existing invoice and
 * relieve their accumulated WIP to COGS exactly once. The invoice itself is
 * created by the shared sales service; this function only adds the exam-specific
 * linkage and the WIP→COGS journal that item-less invoice lines cannot post.
 */
export async function linkExamPapersToInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  params: {
    invoiceId: number;
    customerId: number;
    paperIds: number[];
  }
): Promise<{
  invoiceId: number;
  linkedPaperIds: number[];
  wipRelieved: number;
  cogsJournalId: number | null;
}> {
  const ids = Array.from(new Set(params.paperIds.map(Number).filter(n => Number.isInteger(n) && n > 0)));
  if (ids.length === 0) {
    throw new AccountingError(400, 'At least one examination paper id is required for invoice linking', 'NO_EXAM_PAPERS');
  }
  // Segregation of duties: exam invoicing requires the dedicated exams:invoice
  // permission, not just the generic invoices:write gate on the route.
  if (!hasPermission(actor.role, 'exams:invoice')) {
    throw new AccountingError(403, 'Invoicing examination papers requires the exams:invoice permission', 'EXAMS_INVOICE_PERMISSION_REQUIRED');
  }
  const invRes = await tx.query<{ id: number; invoice_number: string; customer_id: number; total_cost: string }>(
    `SELECT id, invoice_number, customer_id, total_cost::text
       FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, params.invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Invoice not found in active company', 'INVOICE_NOT_FOUND');
  }
  const invoice = invRes.rows[0];
  if (Number(invoice.customer_id) !== Number(params.customerId)) {
    throw new AccountingError(400, 'Invoice customer does not match the examination school', 'INVOICE_CUSTOMER_MISMATCH');
  }

  const papersRes = await tx.query<{
    id: number;
    batch_id: number;
    status: string;
    invoice_id: number | null;
    copies: number;
    billable_quantity: number | null;
    production_job_id: number | null;
    school_customer_id: number;
    learners_count: number;
    price_per_learner: string;
    subject_count: string;
    wip_accumulated: string | null;
    wip_relieved: string | null;
  }>(
    `SELECT p.id, p.batch_id, p.status, p.invoice_id, p.copies,
            COALESCE(p.billable_quantity, p.copies) AS billable_quantity,
            p.production_job_id,
            b.school_customer_id, b.learners_count, b.price_per_learner::text,
            (SELECT COUNT(*)::text FROM exam_papers x
              WHERE x.company_id = p.company_id AND x.batch_id = p.batch_id) AS subject_count,
            j.wip_cost_accumulated::text AS wip_accumulated,
            j.wip_cost_relieved::text AS wip_relieved
       FROM exam_papers p
       JOIN exam_assessment_batches b
         ON b.company_id = p.company_id AND b.id = p.batch_id
       LEFT JOIN printing_jobs j
         ON j.company_id = p.company_id AND j.id = p.production_job_id
      WHERE p.company_id = $1 AND p.id = ANY($2::BIGINT[])
      ORDER BY p.id ASC
      FOR UPDATE OF p`,
    [companyId, ids]
  );
  if (papersRes.rows.length !== ids.length) {
    throw new AccountingError(404, 'One or more examination papers were not found in the active company', 'EXAM_PAPER_NOT_FOUND');
  }

  let relief4 = 0n;
  const allocations: Array<{
    paperId: number;
    batchId: number;
    productionJobId: number;
    quantity: string;
    amount: string;
  }> = [];
  for (const p of papersRes.rows) {
    if (Number(p.school_customer_id) !== Number(params.customerId)) {
      throw new AccountingError(400, 'All examination papers must belong to the invoice school', 'EXAM_SCHOOL_MISMATCH');
    }
    if (p.status !== 'delivered') {
      throw new AccountingError(
        409,
        `Examination paper ${p.id} must be delivered before invoicing (current: ${p.status})`,
        'EXAM_PAPER_NOT_DELIVERED'
      );
    }
    if (p.invoice_id != null) {
      throw new AccountingError(409, `Examination paper ${p.id} is already invoiced`, 'EXAM_PAPER_ALREADY_INVOICED');
    }
    if (!p.production_job_id) {
      throw new AccountingError(409, `Examination paper ${p.id} has no production job`, 'EXAM_PRODUCTION_JOB_MISSING');
    }
    const already = await tx.query<{ id: number }>(
      `SELECT id FROM exam_paper_invoice_links WHERE company_id = $1 AND paper_id = $2`,
      [companyId, p.id]
    );
    if (already.rows.length > 0) {
      throw new AccountingError(409, `Examination paper ${p.id} already has an invoice link`, 'EXAM_PAPER_ALREADY_INVOICED');
    }

    const accumulated4 = parseDecimal4(p.wip_accumulated ?? 0);
    const relieved4 = parseDecimal4(p.wip_relieved ?? 0);
    const paperRelief4 = accumulated4 - relieved4;
    if (paperRelief4 <= 0n) {
      throw new AccountingError(
        409,
        `Examination paper ${p.id} has no accumulated production cost to relieve to COGS`,
        'EXAM_PAPER_HAS_NO_WIP'
      );
    }
    relief4 += paperRelief4;

    const classRevenue4 = parseDecimal4(
      Number(p.learners_count) * Number(p.price_per_learner)
    );
    const subjectCount = Math.max(1, Number(p.subject_count));
    const { roundingMode: examRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
    const allocation4 = divRoundBigInt(classRevenue4, BigInt(subjectCount), examRoundingMode);
    const billableQty = Number(p.billable_quantity ?? p.copies);
    allocations.push({
      paperId: Number(p.id),
      batchId: Number(p.batch_id),
      productionJobId: Number(p.production_job_id),
      quantity: formatDecimal4(parseDecimal4(billableQty)),
      amount: formatDecimal4(allocation4),
    });
  }

  let cogsJournalId: number | null = null;
  if (relief4 > 0n) {
    const ctx = await resolveWorkflowAccounts(tx, companyId, actor);
    const posted = await postJournalEntry(tx, companyId, actor, {
      txnDate: new Date().toISOString().slice(0, 10),
      description: `Examination WIP relief to COGS — Invoice ${invoice.invoice_number}`,
      reference: invoice.invoice_number,
      sourceType: 'exam_production',
      sourceId: params.invoiceId,
      idempotencyKey: `exam-cogs-${companyId}-${params.invoiceId}`,
      lines: [
        {
          accountId: ctx.cogs5000,
          debit: formatDecimal4(relief4),
          credit: '0.0000',
          description: `Examination production COGS — ${invoice.invoice_number}`,
        },
        {
          accountId: ctx.wip1250,
          debit: '0.0000',
          credit: formatDecimal4(relief4),
          description: `Relieve examination WIP — ${invoice.invoice_number}`,
        },
      ],
    });
    cogsJournalId = posted.transaction.id;
  }

  // Exam invoice lines intentionally carry no inventory cost (WIP already
  // consumed the materials). Replace any client-supplied item-less line cost
  // with the exact WIP relief so gross profit and total_cost are not doubled.
  const lineCostRes = await tx.query<{ cost: string }>(
    `SELECT COALESCE(SUM(total_cost), 0)::text AS cost
       FROM invoice_lines
      WHERE company_id = $1 AND invoice_id = $2 AND item_id IS NULL`,
    [companyId, params.invoiceId]
  );
  const lineCost4 = parseDecimal4(lineCostRes.rows[0]?.cost ?? 0);
  const nextInvoiceCost4 = parseDecimal4(invoice.total_cost) - lineCost4 + relief4;
  await tx.query(
    `UPDATE invoices SET total_cost = $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
    [companyId, params.invoiceId, formatDecimal4(nextInvoiceCost4 > 0n ? nextInvoiceCost4 : 0n)]
  );

  const linkedPaperIds: number[] = [];
  for (const allocation of allocations) {
    const ins = await tx.query<{ id: number }>(
      `INSERT INTO exam_paper_invoice_links (
         company_id, paper_id, batch_id, invoice_id, customer_id,
         linked_quantity, linked_amount, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6::NUMERIC(19,4), $7::NUMERIC(19,4), $8)
       ON CONFLICT (company_id, paper_id) DO NOTHING
       RETURNING id`,
      [
        companyId,
        allocation.paperId,
        allocation.batchId,
        params.invoiceId,
        params.customerId,
        allocation.quantity,
        allocation.amount,
        actor.userId,
      ]
    );
    if (ins.rows.length === 0) {
      throw new AccountingError(409, `Examination paper ${allocation.paperId} was invoiced concurrently`, 'EXAM_PAPER_ALREADY_INVOICED');
    }
    await tx.query(
      `UPDATE printing_jobs
          SET invoice_id = $3,
              invoiced_qty = ordered_qty,
              wip_cost_relieved = wip_cost_accumulated,
              cogs_journal_txn_id = COALESCE(cogs_journal_txn_id, $4),
              status = 'completed'
        WHERE company_id = $1 AND id = $2`,
      [companyId, allocation.productionJobId, params.invoiceId, cogsJournalId]
    );
    await tx.query(
      `UPDATE exam_papers
          SET status = 'invoiced', invoice_id = $3
        WHERE company_id = $1 AND id = $2`,
      [companyId, allocation.paperId, params.invoiceId]
    );
    await insertExamPaperEvent(tx, {
      companyId,
      batchId: allocation.batchId,
      paperId: allocation.paperId,
      eventType: 'invoiced',
      fromStatus: 'delivered',
      toStatus: 'invoiced',
      actorUserId: actor.userId,
      invoiceId: params.invoiceId,
      journalTxnId: cogsJournalId,
      metadata: {
        invoiceNumber: invoice.invoice_number,
        linkedQuantity: allocation.quantity,
        linkedAmount: allocation.amount,
      },
    });
    linkedPaperIds.push(allocation.paperId);
  }

  const batchIds = Array.from(new Set(allocations.map(a => a.batchId)));
  if (batchIds.length > 0) {
    await tx.query(
      `UPDATE exam_assessment_batches b
          SET invoice_id = COALESCE(b.invoice_id, $3),
              status = CASE
                WHEN NOT EXISTS (
                  SELECT 1 FROM exam_papers p
                   WHERE p.company_id = b.company_id AND p.batch_id = b.id
                     AND p.status <> 'invoiced'
                ) THEN 'invoiced'
                ELSE b.status
              END
        WHERE b.company_id = $1 AND b.id = ANY($2::BIGINT[])`,
      [companyId, batchIds, params.invoiceId]
    );
  }

  return {
    invoiceId: params.invoiceId,
    linkedPaperIds,
    wipRelieved: toNum(formatDecimal4(relief4)),
    cogsJournalId,
  };
}

export async function deleteExamPaper(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  paperId: number
) {
  const res = await tx.query<{ id: number; job_number: string; status: string; production_job_id: number | null }>(
    `SELECT id, job_number, status, production_job_id FROM exam_papers
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, paperId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Examination paper not found in active company', 'EXAM_PAPER_NOT_FOUND');
  }
  const paper = res.rows[0];
  if (['invoiced', 'completed', 'delivered', 'cancelled'].includes(paper.status)) {
    throw new AccountingError(
      400,
      `${paper.status} examination papers cannot be removed; use a controlled cancellation/reversal`,
      'EXAM_PAPER_IMMUTABLE'
    );
  }

  // A linked production job holds material reservations/requirements. Remove
  // only when no material has been issued; otherwise force the controlled path.
  if (paper.production_job_id) {
    const issued = await tx.query<{ issued: string }>(
      `SELECT COALESCE(SUM(issued_usage_qty), 0)::text AS issued
         FROM job_material_requirements
        WHERE company_id = $1 AND printing_job_id = $2`,
      [companyId, paper.production_job_id]
    );
    if (Number(issued.rows[0]?.issued || 0) > 0) {
      throw new AccountingError(
        409,
        'Cannot delete an examination paper after materials have been issued',
        'EXAM_PAPER_MATERIALS_ISSUED'
      );
    }
  }

  await tx.query(`DELETE FROM exam_papers WHERE company_id = $1 AND id = $2`, [companyId, paperId]);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXAM_PAPER_DELETED',
    tableName: 'exam_papers',
    recordId: paperId,
    oldValues: { jobNumber: paper.job_number, status: paper.status },
  });

  return { deleted: true, paperId, jobNumber: paper.job_number };
}

