import { Transaction } from '@electric-sql/pglite';
import { AccountingError, ActorContext, getCompanyAccountingPrefs } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import { isoDateOnly, todayIsoDate } from './commercialHelpers.ts';
import { readMasterSettingsBundle } from './settingsService.ts';
import { DEFAULT_MASTER_SETTINGS } from '../../shared/settingsSchema.ts';
import {
  CampaignTerms,
  resolveEffectiveTerms,
  serializeTerms,
} from './referralConfigService.ts';
import {
  findActiveAttribution,
  recordReferralAttribution,
} from './referralAttributionService.ts';
import {
  accrueReferralEventAndJournal,
  computeReferrerReward4,
  resolveSmartOpsAccounts,
} from './smartOpsService.ts';
import { qualifyReferralEvent } from './referralQualificationService.ts';
import { creditReferralRewardToWallet } from './referralRewardService.ts';
import { releaseReservation } from './referralBudgetService.ts';

export interface CustomerReferralEligibility {
  featureEnabled: boolean;
  eligible: boolean;
  isNewCustomer: boolean;
  hasReferrer: boolean;
  referrerCustomerId: number | null;
  referrerName: string | null;
  refereeDiscountPercent: number;
  referrerRewardPercent: number;
  maxRefereeDiscountPerOrder: number | null;
  maxReferrerRewardPerOrder: number | null;
  minQualifyingSpend: number;
  rewardTrigger: 'on_paid' | 'on_invoiced';
  attributionId: number | null;
  referralCode: string | null;
  dateJoined: string | null;
  reason: string | null;
}

async function readReferralSettings(tx: Transaction, companyId: number) {
  try {
    const { settings } = await readMasterSettingsBundle(tx, companyId);
    return settings.referral ?? DEFAULT_MASTER_SETTINGS.referral;
  } catch {
    return DEFAULT_MASTER_SETTINGS.referral;
  }
}

export async function getCustomerReferralEligibility(
  tx: Transaction,
  companyId: number,
  customerId: number,
  excludeInvoiceId?: number | null
): Promise<CustomerReferralEligibility> {
  const settingsRef = await readReferralSettings(tx, companyId);
  const featureEnabled = Boolean(settingsRef.enabled);

  const custRes = await tx.query<{
    id: number;
    company_name: string;
    referred_by_customer_id: number | null;
    opening_balance_invoice_id: number | null;
    date_joined: string | null;
    created_at: string | null;
  }>(
    `SELECT id, company_name, referred_by_customer_id, opening_balance_invoice_id,
            date_joined::text, created_at::text
       FROM customers
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const cust = custRes.rows[0];
  const dateJoined = isoDateOnly(cust.date_joined) || isoDateOnly(cust.created_at) || todayIsoDate();

  const activeAttr = await findActiveAttribution(tx, companyId, customerId);
  const referrerCustomerId =
    activeAttr?.referrerCustomerId ??
    (cust.referred_by_customer_id != null ? Number(cust.referred_by_customer_id) : null);

  let referrerName: string | null = null;
  let referrerEligible = true;
  if (referrerCustomerId != null) {
    const refRes = await tx.query<{ company_name: string; is_active: boolean; customer_status: string }>(
      `SELECT company_name, is_active, customer_status
         FROM customers
        WHERE company_id = $1 AND id = $2
        LIMIT 1`,
      [companyId, referrerCustomerId]
    );
    if (refRes.rows.length > 0) {
      referrerName = refRes.rows[0].company_name;
      referrerEligible = Boolean(refRes.rows[0].is_active) && refRes.rows[0].customer_status === 'active';
    } else {
      referrerEligible = false;
    }
  }

  let referralCode: string | null = null;
  if (activeAttr?.referralCodeId) {
    const cRes = await tx.query<{ code: string }>(
      `SELECT code FROM referral_codes WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, activeAttr.referralCodeId]
    );
    referralCode = cRes.rows[0]?.code ?? null;
  } else if (referrerCustomerId != null) {
    const cRes = await tx.query<{ code: string }>(
      `SELECT code FROM referral_codes
        WHERE company_id = $1 AND referrer_customer_id = $2 AND is_active = TRUE
        ORDER BY id ASC LIMIT 1`,
      [companyId, referrerCustomerId]
    );
    referralCode = cRes.rows[0]?.code ?? null;
  }

  // Check first-order status across both non-voided invoices (excluding opening balance & current invoice) and POS orders.
  const invCntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM invoices
      WHERE company_id = $1
        AND customer_id = $2
        AND status <> 'voided'
        AND id IS DISTINCT FROM $3::BIGINT
        AND id IS DISTINCT FROM $4::BIGINT`,
    [
      companyId,
      customerId,
      cust.opening_balance_invoice_id ?? null,
      excludeInvoiceId ?? null,
    ]
  );
  const posCntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM pos_orders
      WHERE company_id = $1 AND customer_id = $2 AND status = 'completed'`,
    [companyId, customerId]
  );
  const prevInvCount = Number(invCntRes.rows[0]?.cnt || 0);
  const prevPosCount = Number(posCntRes.rows[0]?.cnt || 0);
  const isNewCustomer = prevInvCount === 0 && prevPosCount === 0;

  // Check attribution window using date_joined (recently added customer check) or attribution valid_until.
  const windowDays = activeAttr?.termsSnapshot?.attributionWindowDays ?? settingsRef.attributionWindowDays ?? 90;
  let windowExpired = false;
  if (activeAttr?.validUntil) {
    windowExpired = Date.now() > new Date(activeAttr.validUntil).getTime();
  } else if (dateJoined && windowDays > 0) {
    const joinedMs = new Date(`${dateJoined}T00:00:00Z`).getTime();
    const diffDays = (Date.now() - joinedMs) / 86400000;
    windowExpired = diffDays > windowDays;
  }

  const prevEvtRes = await tx.query<{ id: number }>(
    `SELECT id FROM referral_events
      WHERE company_id = $1
        AND referee_customer_id = $2
        AND status NOT IN ('voided', 'reversed')
        AND ($3::BIGINT IS NULL OR invoice_id IS DISTINCT FROM $3::BIGINT)
      LIMIT 1`,
    [companyId, customerId, excludeInvoiceId ?? null]
  );
  const alreadyRewarded = prevEvtRes.rows.length > 0;

  let refereeDiscountPercent = Number(settingsRef.refereeDiscountPercent ?? 5);
  let referrerRewardPercent = Number(settingsRef.referrerRewardPercent ?? 5);
  let maxRefereeDiscountPerOrder = settingsRef.maxRefereeDiscountPerOrder ?? null;
  let maxReferrerRewardPerOrder = settingsRef.maxReferrerRewardPerOrder ?? null;

  let targetProgramId = activeAttr?.programId ?? null;
  let targetCampaignId = activeAttr?.campaignId ?? null;

  if ((!targetCampaignId || !targetProgramId) && referrerCustomerId != null) {
    const codeRowRes = await tx.query<{ program_id: number; campaign_id: number | null }>(
      `SELECT rc.program_id, rc.campaign_id
         FROM referral_codes rc
         JOIN referral_programs rp ON rp.company_id = rc.company_id AND rp.id = rc.program_id
        WHERE rc.company_id = $1 AND rc.referrer_customer_id = $2 AND rc.is_active = TRUE AND rp.is_active = TRUE
        ORDER BY rc.id DESC LIMIT 1`,
      [companyId, referrerCustomerId]
    );
    if (codeRowRes.rows.length > 0) {
      targetProgramId = Number(codeRowRes.rows[0].program_id);
      targetCampaignId = codeRowRes.rows[0].campaign_id ? Number(codeRowRes.rows[0].campaign_id) : null;
    }
  }

  if (!targetCampaignId || !targetProgramId) {
    const campRes = await tx.query<{ id: number; program_id: number }>(
      `SELECT c.id, c.program_id
         FROM referral_campaigns c
         JOIN referral_programs p ON p.company_id = c.company_id AND p.id = c.program_id
        WHERE c.company_id = $1
          AND c.lifecycle_status = 'active'
          AND p.is_active = TRUE
          AND (c.ends_at IS NULL OR c.ends_at >= CURRENT_DATE)
        ORDER BY (c.tracking_code = 'AUTO-REF-PROGRAM') ASC, c.id DESC
        LIMIT 1`,
      [companyId]
    );
    if (campRes.rows.length > 0) {
      targetCampaignId = Number(campRes.rows[0].id);
      targetProgramId = Number(campRes.rows[0].program_id);
    }
  }

  if (targetCampaignId && targetProgramId) {
    const campTerms = await resolveEffectiveTerms(tx, companyId, {
      programId: targetProgramId,
      campaignId: targetCampaignId,
    });
    if (campTerms) {
      if (campTerms.refereeDiscountType === 'percent') {
        refereeDiscountPercent = toMoneyNumber(campTerms.refereeDiscountValue4);
      }
      if (campTerms.referrerRewardType === 'percent_commission') {
        referrerRewardPercent = toMoneyNumber(campTerms.referrerRewardValue4);
      }
      if (campTerms.maxRefereeDiscountPerOrder4 != null) {
        maxRefereeDiscountPerOrder = toMoneyNumber(campTerms.maxRefereeDiscountPerOrder4);
      }
      if (campTerms.maxReferrerRewardPerOrder4 != null) {
        maxReferrerRewardPerOrder = toMoneyNumber(campTerms.maxReferrerRewardPerOrder4);
      }
    }
  }

  const hasReferrer = referrerCustomerId != null && referrerEligible;
  let reason: string | null = null;
  if (!featureEnabled) reason = 'Referral program is turned off in settings';
  else if (!hasReferrer) reason = referrerCustomerId == null ? 'Customer has no referrer' : 'Referring customer is inactive';
  else if (!isNewCustomer) reason = 'Customer already has prior invoices or orders';
  else if (alreadyRewarded) reason = 'Referral discount has already been applied for this customer';
  else if (windowExpired) reason = `Customer joined more than ${windowDays} days ago`;

  const eligible =
    featureEnabled &&
    hasReferrer &&
    (!settingsRef.requireFirstOrderOnly || isNewCustomer) &&
    !alreadyRewarded &&
    !windowExpired;

  return {
    featureEnabled,
    eligible,
    isNewCustomer,
    hasReferrer,
    referrerCustomerId,
    referrerName,
    refereeDiscountPercent,
    referrerRewardPercent,
    maxRefereeDiscountPerOrder,
    maxReferrerRewardPerOrder,
    minQualifyingSpend: Number(settingsRef.minQualifyingSpend ?? 0),
    rewardTrigger: settingsRef.rewardTrigger === 'on_invoiced' ? 'on_invoiced' : 'on_paid',
    attributionId: activeAttr?.id ?? null,
    referralCode,
    dateJoined,
    reason,
  };
}

/**
 * Ensures an active referral program, campaign (seeded from settings.referral),
 * and referrer referral_code exist when the company's referral feature is enabled
 * and no manual active campaign/code exists yet for this referrer.
 */
async function ensureCompanyReferralInfraForReferrer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  referrerCustomerId: number
): Promise<{
  referralCodeId: number;
  programId: number;
  campaignId: number;
  code: string;
  terms: CampaignTerms;
  expenseAccountId: number;
  liabilityAccountId: number;
}> {
  const settingsRef = await readReferralSettings(tx, companyId);
  const smartAccts = await resolveSmartOpsAccounts(tx, companyId, actor);

  // 1. Prefer an existing active referral code owned by the referrer with an active campaign
  const existingCodeRes = await tx.query<any>(
    `SELECT rc.id, rc.program_id, rc.campaign_id, rc.code,
            rp.reward_expense_account_id, rp.reward_liability_account_id
       FROM referral_codes rc
       JOIN referral_programs rp ON rp.company_id = rc.company_id AND rp.id = rc.program_id
      WHERE rc.company_id = $1
        AND rc.referrer_customer_id = $2
        AND rc.is_active = TRUE
        AND rp.is_active = TRUE
      ORDER BY rc.id ASC
      LIMIT 1`,
    [companyId, referrerCustomerId]
  );

  if (existingCodeRes.rows.length > 0) {
    const row = existingCodeRes.rows[0];
    const terms = await resolveEffectiveTerms(tx, companyId, {
      programId: Number(row.program_id),
      campaignId: row.campaign_id ? Number(row.campaign_id) : null,
    });
    if (terms && terms.lifecycleStatus === 'active') {
      return {
        referralCodeId: Number(row.id),
        programId: Number(row.program_id),
        campaignId: terms.campaignId,
        code: row.code,
        terms,
        expenseAccountId: row.reward_expense_account_id
          ? Number(row.reward_expense_account_id)
          : smartAccts.marketingExpense6450,
        liabilityAccountId: row.reward_liability_account_id
          ? Number(row.reward_liability_account_id)
          : smartAccts.referralPayable2150,
      };
    }
  }

  // 2. Otherwise locate any active campaign, or seed the default company campaign from settings.referral.
  let programId: number | null = null;
  let campaignId: number | null = null;

  const activeCamp = await tx.query<{ id: number; program_id: number }>(
    `SELECT c.id, c.program_id
       FROM referral_campaigns c
       JOIN referral_programs p ON p.company_id = c.company_id AND p.id = c.program_id
      WHERE c.company_id = $1
        AND c.lifecycle_status = 'active'
        AND p.is_active = TRUE
        AND (c.ends_at IS NULL OR c.ends_at >= CURRENT_DATE)
      ORDER BY (c.tracking_code = 'AUTO-REF-PROGRAM') ASC, c.id DESC
      LIMIT 1`,
    [companyId]
  );

  if (activeCamp.rows.length > 0) {
    campaignId = Number(activeCamp.rows[0].id);
    programId = Number(activeCamp.rows[0].program_id);
  } else {
    const existingProg = await tx.query<{ id: number }>(
      `SELECT id FROM referral_programs
        WHERE company_id = $1 AND name = 'Customer Referral Program' AND is_active = TRUE
        LIMIT 1`,
      [companyId]
    );
    if (existingProg.rows.length > 0) {
      programId = Number(existingProg.rows[0].id);
    } else {
      const pIns = await tx.query<{ id: number }>(
        `INSERT INTO referral_programs (
           company_id, name, description, referrer_reward_type, referrer_reward_value,
           referee_discount_type, referee_discount_value, min_qualifying_spend,
           reward_expense_account_id, reward_liability_account_id, is_active, created_by
         ) VALUES (
           $1, 'Customer Referral Program', 'Default company referral rewards program',
           'percent_commission', $2::NUMERIC(19,4),
           'percent', $3::NUMERIC(19,4), $4::NUMERIC(19,4),
           $5, $6, TRUE, $7
         ) RETURNING id`,
        [
          companyId,
          formatDecimal4(parseDecimal4(settingsRef.referrerRewardPercent ?? 5)),
          formatDecimal4(parseDecimal4(settingsRef.refereeDiscountPercent ?? 5)),
          formatDecimal4(parseDecimal4(settingsRef.minQualifyingSpend ?? 0)),
          smartAccts.marketingExpense6450,
          smartAccts.referralPayable2150,
          actor.userId,
        ]
      );
      programId = Number(pIns.rows[0].id);
    }

    const trackingCode = 'AUTO-REF-PROGRAM';
    const existingAutoCamp = await tx.query<{ id: number }>(
      `SELECT id FROM referral_campaigns
        WHERE company_id = $1 AND LOWER(tracking_code) = LOWER($2)
        LIMIT 1`,
      [companyId, trackingCode]
    );
    if (existingAutoCamp.rows.length > 0) {
      campaignId = Number(existingAutoCamp.rows[0].id);
    } else {
      const today = todayIsoDate();
      const cIns = await tx.query<{ id: number }>(
        `INSERT INTO referral_campaigns (
           company_id, program_id, name, channel, tracking_code, target_referrals, budget_amount,
           status, lifecycle_status,
           referrer_reward_type, referrer_reward_value,
           referee_discount_type, referee_discount_value,
           max_referrer_reward_per_order, max_referee_discount_per_order,
           reward_approval_threshold, attribution_window_days, eligible_item_types,
           starts_at, ends_at,
           finance_approved_at, finance_approved_by,
           management_approved_at, management_approved_by,
           activated_at, created_by
         ) VALUES (
           $1, $2, 'Default Referral Campaign', 'walk_in', $3, 1000, 999999999.0000,
           'active', 'active',
           'percent_commission', $4::NUMERIC(19,4),
           'percent', $5::NUMERIC(19,4),
           $6::NUMERIC(19,4), $7::NUMERIC(19,4),
           $8::NUMERIC(19,4), $9, $10::TEXT[],
           $11::DATE, '2099-12-31'::DATE,
           NOW(), $12, NOW(), $12, NOW(), $12
         ) RETURNING id`,
        [
          companyId,
          programId,
          trackingCode,
          formatDecimal4(parseDecimal4(settingsRef.referrerRewardPercent ?? 5)),
          formatDecimal4(parseDecimal4(settingsRef.refereeDiscountPercent ?? 5)),
          settingsRef.maxReferrerRewardPerOrder != null
            ? formatDecimal4(parseDecimal4(settingsRef.maxReferrerRewardPerOrder))
            : null,
          settingsRef.maxRefereeDiscountPerOrder != null
            ? formatDecimal4(parseDecimal4(settingsRef.maxRefereeDiscountPerOrder))
            : null,
          settingsRef.rewardApprovalThreshold != null
            ? formatDecimal4(parseDecimal4(settingsRef.rewardApprovalThreshold))
            : '1000000.0000',
          Math.max(1, Number(settingsRef.attributionWindowDays ?? 90)),
          settingsRef.eligibleItemTypes?.length
            ? settingsRef.eligibleItemTypes
            : ['stationery', 'printing_service', 'printed_product'],
          today,
          actor.userId,
        ]
      );
      campaignId = Number(cIns.rows[0].id);
    }
  }

  // 3. Ensure a referral_code exists for this referrer
  let referralCodeId: number;
  let codeStr: string;
  if (existingCodeRes.rows.length > 0) {
    referralCodeId = Number(existingCodeRes.rows[0].id);
    codeStr = existingCodeRes.rows[0].code;
    if (!existingCodeRes.rows[0].campaign_id) {
      await tx.query(
        `UPDATE referral_codes SET campaign_id = $3 WHERE company_id = $1 AND id = $2`,
        [companyId, referralCodeId, campaignId]
      );
    }
  } else {
    const custRes = await tx.query<{ company_name: string; phone: string | null; customer_code: string | null }>(
      `SELECT company_name, phone, customer_code FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, referrerCustomerId]
    );
    if (custRes.rows.length === 0) {
      throw new AccountingError(404, 'Referring customer not found', 'CUSTOMER_NOT_FOUND');
    }
    const cust = custRes.rows[0];
    const baseCode = `REF-${String(cust.customer_code || referrerCustomerId).replace(/[^A-Z0-9-]/gi, '').toUpperCase()}`;
    codeStr = baseCode;
    const collision = await tx.query<{ id: number }>(
      `SELECT id FROM referral_codes WHERE company_id = $1 AND LOWER(code) = LOWER($2) LIMIT 1`,
      [companyId, codeStr]
    );
    if (collision.rows.length > 0) {
      codeStr = `${baseCode}-${referrerCustomerId}`;
    }
    const codeIns = await tx.query<{ id: number }>(
      `INSERT INTO referral_codes (
         company_id, program_id, campaign_id, referrer_customer_id,
         referrer_name, referrer_phone, code, is_active
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
       RETURNING id`,
      [companyId, programId, campaignId, referrerCustomerId, cust.company_name, cust.phone || null, codeStr]
    );
    referralCodeId = Number(codeIns.rows[0].id);
  }

  const terms = await resolveEffectiveTerms(tx, companyId, { programId, campaignId });
  if (!terms) {
    throw new AccountingError(409, 'Failed to resolve referral campaign terms', 'REFERRAL_NO_CAMPAIGN');
  }

  return {
    referralCodeId,
    programId,
    campaignId,
    code: codeStr,
    terms,
    expenseAccountId: smartAccts.marketingExpense6450,
    liabilityAccountId: smartAccts.referralPayable2150,
  };
}

export async function recordCustomerReferrerOnCreate(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  customerId: number,
  referrerCustomerId: number
) {
  if (referrerCustomerId === customerId) {
    throw new AccountingError(400, 'A customer cannot be referred by themselves', 'REFERRAL_SELF_REFERRAL');
  }
  const refCheck = await tx.query<{ id: number }>(
    `SELECT id FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, referrerCustomerId]
  );
  if (refCheck.rows.length === 0) {
    throw new AccountingError(404, 'Referring customer not found', 'CUSTOMER_NOT_FOUND');
  }

  await tx.query(
    `UPDATE customers SET referred_by_customer_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, customerId, referrerCustomerId]
  );

  // Preserve strict verbal attribution if referrer already has an active program/code;
  // otherwise keep referred_by_customer_id stored and record attribution if referral is enabled
  // without breaking campaign activation tests when a custom campaign isn't active yet.
  try {
    await recordReferralAttribution(tx, companyId, actor, {
      customerId,
      referrerCustomerId,
      method: 'verbal',
      sourceContext: 'customer_registration',
    });
  } catch (err: any) {
    const soft =
      err?.code === 'REFERRAL_NO_CAMPAIGN' ||
      err?.code === 'REFERRAL_CAMPAIGN_UNAVAILABLE' ||
      err?.code === 'REFERRAL_NO_PROGRAM';
    if (!soft) throw err;
  }
}

export async function applyReferralTrackingOnInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  params: {
    invoiceId: number;
    invoiceNumber: string;
    invoiceDate: string;
    customerId: number;
    grossSubtotal4: bigint;
    refereeDiscount4: bigint;
    netSales4: bigint;
    isSalesReceipt: boolean;
  }
): Promise<{
  eventId: number;
  referralCodeId: number;
  attributionId: number | null;
  awarded: boolean;
  walletTxnId: number | null;
} | null> {
  const elig = await getCustomerReferralEligibility(tx, companyId, params.customerId, params.invoiceId);
  if (!elig.featureEnabled || !elig.eligible || !elig.referrerCustomerId) {
    return null;
  }

  const infra = await ensureCompanyReferralInfraForReferrer(
    tx,
    companyId,
    actor,
    elig.referrerCustomerId
  );

  // Ensure attribution exists (and links cleanly to the code/campaign).
  let attributionId = elig.attributionId;
  if (!attributionId) {
    try {
      const attr = await recordReferralAttribution(tx, companyId, actor, {
        customerId: params.customerId,
        referrerCustomerId: elig.referrerCustomerId,
        method: 'verbal',
        referralCodeId: infra.referralCodeId,
        programId: infra.programId,
        campaignId: infra.campaignId,
        sourceContext: 'invoice_referral_discount',
      });
      attributionId = attr.id;
    } catch (err: any) {
      if (err?.code === 'REFERRAL_ALREADY_ATTRIBUTED') {
        const existing = await findActiveAttribution(tx, companyId, params.customerId);
        attributionId = existing?.id ?? null;
      } else {
        throw err;
      }
    }
  }

  const qualifyingAmount4 = params.netSales4 > 0n ? params.netSales4 : 0n;
  const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const reward4 = computeReferrerReward4(
    qualifyingAmount4,
    infra.terms.referrerRewardType,
    infra.terms.referrerRewardValue4,
    infra.terms.maxReferrerRewardPerOrder4,
    roundingMode
  );

  const eventId = await accrueReferralEventAndJournal(tx, companyId, actor, {
    referralCodeId: infra.referralCodeId,
    programId: infra.programId,
    campaignId: infra.campaignId,
    refereeCustomerId: params.customerId,
    posOrderId: null,
    invoiceId: params.invoiceId,
    qualifyingAmount4,
    refereeDiscount4: params.refereeDiscount4,
    rewardAmount4: reward4,
    expenseAccountId: infra.expenseAccountId,
    liabilityAccountId: infra.liabilityAccountId,
    txnDate: params.invoiceDate,
    reference: params.invoiceNumber,
    notes: `Invoice referral discount for ${params.invoiceNumber} (${infra.code})`,
    status: 'pending',
    method: 'verbal',
    termsSnapshot: serializeTerms(infra.terms),
    referrerCustomerId: elig.referrerCustomerId,
  });

  await tx.query(
    `UPDATE invoices
        SET referral_discount_amount = $3::NUMERIC(19,4),
            referral_code_id = $4,
            referral_attribution_id = $5,
            referral_event_id = $6
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      params.invoiceId,
      formatDecimal4(params.refereeDiscount4),
      infra.referralCodeId,
      attributionId,
      eventId,
    ]
  );

  // Attempt immediate qualification & wallet awarding when settled (Sales Receipt) or configured as 'on_invoiced'.
  let awarded = false;
  let walletTxnId: number | null = null;
  if (params.isSalesReceipt || elig.rewardTrigger === 'on_invoiced') {
    const res = await tryQualifyAndAwardInvoiceReferral(tx, companyId, actor, params.invoiceId);
    awarded = Boolean(res?.awarded);
    walletTxnId = res?.walletTxnId ?? null;
  }

  return {
    eventId,
    referralCodeId: infra.referralCodeId,
    attributionId,
    awarded,
    walletTxnId,
  };
}

export async function tryQualifyAndAwardInvoiceReferral(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  invoiceId: number
): Promise<{ eventId: number; status: string; awarded: boolean; walletTxnId: number | null } | null> {
  const evRes = await tx.query<any>(
    `SELECT re.*, rp.reward_expense_account_id
       FROM referral_events re
       JOIN referral_programs rp ON rp.company_id = re.company_id AND rp.id = re.program_id
      WHERE re.company_id = $1 AND re.invoice_id = $2 AND re.reversal_of_id IS NULL
      ORDER BY re.id DESC
      LIMIT 1`,
    [companyId, invoiceId]
  );
  if (evRes.rows.length === 0) return null;
  const ev = evRes.rows[0];
  if (ev.status === 'voided' || ev.status === 'reversed') return null;
  if (ev.status === 'credited' || ev.status === 'paid') {
    return {
      eventId: Number(ev.id),
      status: String(ev.status),
      awarded: true,
      walletTxnId: ev.wallet_txn_id ? Number(ev.wallet_txn_id) : null,
    };
  }

  const invRes = await tx.query<{
    id: number;
    invoice_number: string;
    status: string;
    is_sales_receipt: boolean;
    balance_due: string;
  }>(
    `SELECT id, invoice_number, status, is_sales_receipt, balance_due::text
       FROM invoices
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, invoiceId]
  );
  if (invRes.rows.length === 0) return null;
  const inv = invRes.rows[0];
  if (inv.status === 'voided') return null;

  const settingsRef = await readReferralSettings(tx, companyId);
  const triggerOnInvoiced = settingsRef.rewardTrigger === 'on_invoiced';
  const isPaid = Boolean(inv.is_sales_receipt) || parseDecimal4(inv.balance_due) <= 0n;
  if (!isPaid && !triggerOnInvoiced) {
    return { eventId: Number(ev.id), status: String(ev.status), awarded: false, walletTxnId: null };
  }

  // Only confirm delivery automatically if there are no incomplete printing_jobs blocking delivery.
  const jobsRes = await tx.query<{ total: string; done: string }>(
    `SELECT COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE status IN ('delivered', 'completed'))::text AS done
       FROM printing_jobs WHERE company_id = $1 AND invoice_id = $2`,
    [companyId, invoiceId]
  );
  const jobTotal = Number(jobsRes.rows[0]?.total || 0);
  const jobDone = Number(jobsRes.rows[0]?.done || 0);
  if (jobTotal > 0 && jobDone < jobTotal && !triggerOnInvoiced) {
    return { eventId: Number(ev.id), status: String(ev.status), awarded: false, walletTxnId: null };
  }

  try {
    const qualified = await qualifyReferralEvent(tx, companyId, actor, Number(ev.id), {
      deliveryEvidence: {
        type: inv.is_sales_receipt ? 'pos_completed' : 'staff_confirmation',
        reference: inv.invoice_number,
      },
      allowUnpaidOnInvoiced: triggerOnInvoiced,
    });

    if (qualified.alreadyQualified) {
      return {
        eventId: Number(ev.id),
        status: qualified.status,
        awarded: true,
        walletTxnId: ev.wallet_txn_id ? Number(ev.wallet_txn_id) : null,
      };
    }

    const updatedEvRes = await tx.query<{ approval_request_id: number | null; reward_amount: string }>(
      `SELECT approval_request_id, reward_amount::text FROM referral_events WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(ev.id)]
    );
    const approvalReqId = updatedEvRes.rows[0]?.approval_request_id;
    const reward4 = parseDecimal4(updatedEvRes.rows[0]?.reward_amount || '0');
    if (approvalReqId != null || reward4 <= 0n) {
      // At/above approval threshold or zero reward → leave approved for manual authorisation or skip credit
      return { eventId: Number(ev.id), status: 'approved', awarded: false, walletTxnId: null };
    }

    const smartAccts = await resolveSmartOpsAccounts(tx, companyId, actor);
    const expenseAcctId = ev.reward_expense_account_id
      ? Number(ev.reward_expense_account_id)
      : smartAccts.marketingExpense6450;

    const credited = await creditReferralRewardToWallet(tx, companyId, actor, {
      eventId: Number(ev.id),
      expenseAccountId: expenseAcctId,
    });
    return {
      eventId: Number(ev.id),
      status: credited.status,
      awarded: credited.status === 'credited',
      walletTxnId: credited.walletTxnId,
    };
  } catch (err: any) {
    const nonFatalCodes = [
      'REFERRAL_FRAUD_HOLD',
      'REFERRAL_REWARD_APPROVAL_REQUIRED',
      'REFERRAL_THRESHOLD_UNCONFIGURED',
      'REFERRAL_NOT_QUALIFIED',
    ];
    if (nonFatalCodes.includes(err?.code)) {
      return { eventId: Number(ev.id), status: String(ev.status), awarded: false, walletTxnId: null };
    }
    throw err;
  }
}

export async function voidPendingInvoiceReferral(
  tx: Transaction,
  companyId: number,
  invoiceId: number,
  reason?: string
): Promise<void> {
  const evRes = await tx.query<any>(
    `SELECT id, status, reservation_id, referral_code_id, qualifying_amount::text, reward_amount::text
       FROM referral_events
      WHERE company_id = $1 AND invoice_id = $2 AND reversal_of_id IS NULL
      ORDER BY id DESC
      LIMIT 1`,
    [companyId, invoiceId]
  );
  if (evRes.rows.length === 0) return;
  const ev = evRes.rows[0];
  if (ev.status === 'pending' || ev.status === 'approved') {
    if (ev.reservation_id != null) {
      await releaseReservation(tx, companyId, Number(ev.reservation_id));
    }
    await tx.query(
      `UPDATE referral_events
          SET status = 'voided',
              notes = COALESCE(notes || ' | ', '') || $3
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(ev.id), reason || 'Invoice voided']
    );
    await tx.query(
      `UPDATE referral_codes
          SET conversions_count = GREATEST(0, conversions_count - 1),
              total_referred_revenue = GREATEST(0, total_referred_revenue - $3::NUMERIC(19,4)),
              total_rewards_earned = GREATEST(0, total_rewards_earned - $4::NUMERIC(19,4)),
              reward_balance = GREATEST(0, reward_balance - $4::NUMERIC(19,4))
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(ev.referral_code_id), ev.qualifying_amount, ev.reward_amount]
    );
  }
}
