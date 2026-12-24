import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { queueMessage } from './communicationsService.ts';

export interface Phase2FollowUpTickResult {
  expiringQuotesFlagged: number;
  overdueInvoicesQueued: number;
  openEnquiriesFlagged: number;
  skippedOptOutCount: number;
  errors: string[];
}

/**
 * Idempotent Phase 2 growth & follow-up sweep.
 * Reuses existing `customer_interactions`, `communications_messages`,
 * `communication_suppressions`, and `public_enquiries` tables.
 *
 * SAFETY GUARANTEES:
 * - Respects customer `do_not_contact` flag and `communication_suppressions`.
 * - Strictly idempotent: checks existing open follow-ups / dedup keys before creating.
 * - NEVER auto-confirms payments, posts journals, issues refunds, writes off debt,
 *   changes credit limits, or alters approved quotation prices.
 * - Messages queued here remain in `queued` state (never falsely marked `delivered`).
 */
export async function runPhase2FollowUpSweep(
  tx: Transaction,
  companyId: number,
  options: { quoteExpiringDays?: number; queueExternalReminders?: boolean } = {}
): Promise<Phase2FollowUpTickResult> {
  const quoteDays = Math.max(1, Math.min(30, Number(options.quoteExpiringDays || 3)));
  const queueExternal = Boolean(options.queueExternalReminders);
  const result: Phase2FollowUpTickResult = {
    expiringQuotesFlagged: 0,
    overdueInvoicesQueued: 0,
    openEnquiriesFlagged: 0,
    skippedOptOutCount: 0,
    errors: [],
  };

  // 1. Expiring quotation follow-ups (create internal CRM follow-up task once per quote)
  try {
    const expRes = await tx.query<{
      id: number;
      quote_number: string;
      customer_id: number;
      company_name: string;
      valid_until: string;
      do_not_contact: boolean;
    }>(
      `SELECT q.id, q.quote_number, q.customer_id, c.company_name,
              q.valid_until::text AS valid_until,
              COALESCE(c.do_not_contact, FALSE) AS do_not_contact
         FROM quotes q
         JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
        WHERE q.company_id = $1
          AND q.status = 'sent'
          AND q.valid_until IS NOT NULL
          AND q.valid_until >= CURRENT_DATE
          AND q.valid_until <= CURRENT_DATE + ($2::int)
          AND NOT EXISTS (
            SELECT 1 FROM customer_interactions ci
             WHERE ci.company_id = q.company_id
               AND ci.related_entity_type = 'quote_expiry'
               AND ci.related_entity_id = q.id
               AND ci.status = 'open'
          )
        LIMIT 50`,
      [companyId, quoteDays]
    );

    for (const q of expRes.rows) {
      await tx.query(
        `INSERT INTO customer_interactions (
           company_id, customer_id, interaction_type, direction, subject, body,
           status, follow_up_due_at, related_entity_type, related_entity_id
         ) VALUES ($1,$2,'follow_up','internal',$3,$4,'open',NOW() + INTERVAL '4 hours','quote_expiry',$5)`,
        [
          companyId,
          q.customer_id,
          `Follow up expiring quote ${q.quote_number}`,
          `Quote ${q.quote_number} for ${q.company_name} expires on ${String(q.valid_until).slice(0, 10)}. Review before contacting customer.${q.do_not_contact ? ' NOTE: Customer has opted out of outbound messaging.' : ''}`,
          q.id,
        ]
      );
      result.expiringQuotesFlagged += 1;
    }
  } catch (err: any) {
    result.errors.push(`quote_expiry_sweep: ${err?.message || String(err)}`);
  }

  // 2. Unhandled public enquiries (> 2 hours old) flagged once for staff review
  try {
    const enqRes = await tx.query<{ id: number; enquiry_number: string; contact_name: string }>(
      `SELECT id, enquiry_number, contact_name
         FROM public_enquiries
        WHERE company_id = $1
          AND status = 'new'
          AND follow_up_notified_at IS NULL
          AND created_at <= NOW() - INTERVAL '2 hours'
        LIMIT 50`,
      [companyId]
    );
    for (const e of enqRes.rows) {
      await tx.query(
        `UPDATE public_enquiries SET follow_up_notified_at = NOW(), updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, e.id]
      );
      await writeAuditLog(tx, {
        companyId,
        actorUsername: 'system',
        action: 'ENQUIRY_FOLLOW_UP_FLAGGED',
        tableName: 'public_enquiries',
        recordId: Number(e.id),
        newValues: { enquiryNumber: e.enquiry_number, contactName: e.contact_name },
      });
      result.openEnquiriesFlagged += 1;
    }
  } catch (err: any) {
    result.errors.push(`enquiry_sweep: ${err?.message || String(err)}`);
  }

  // 3. Optional overdue invoice draft reminders respecting opt-out & suppression lists
  if (queueExternal) {
    try {
      const invRes = await tx.query<{
        id: number;
        invoice_number: string;
        customer_id: number;
        company_name: string;
        phone: string | null;
        balance_due: string;
        currency_code: string;
        due_date: string;
        do_not_contact: boolean;
      }>(
        `SELECT i.id, i.invoice_number, i.customer_id, c.company_name, c.phone,
                i.balance_due::text AS balance_due, i.currency_code,
                i.due_date::text AS due_date,
                COALESCE(c.do_not_contact, FALSE) AS do_not_contact
           FROM invoices i
           JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
          WHERE i.company_id = $1
            AND i.is_sales_receipt = FALSE
            AND i.status = 'overdue'
            AND i.balance_due > 0
            AND NOT EXISTS (
              SELECT 1 FROM customer_interactions ci
               WHERE ci.company_id = i.company_id
                 AND ci.related_entity_type = 'overdue_reminder'
                 AND ci.related_entity_id = i.id
                 AND ci.created_at >= NOW() - INTERVAL '7 days'
            )
          LIMIT 25`,
        [companyId]
      );

      for (const inv of invRes.rows) {
        if (inv.do_not_contact || !inv.phone) {
          result.skippedOptOutCount += 1;
          continue;
        }
        // Check explicit whatsapp consent revocation
        const revokedRes = await tx.query<{ status: string }>(
          `SELECT status FROM communication_consents
            WHERE company_id = $1 AND customer_id = $2 AND channel = 'whatsapp'
            ORDER BY created_at DESC LIMIT 1`,
          [companyId, inv.customer_id]
        );
        if (revokedRes.rows[0]?.status === 'revoked' || revokedRes.rows[0]?.status === 'denied') {
          result.skippedOptOutCount += 1;
          continue;
        }

        const msg = await queueMessage(tx, companyId, {
          channel: 'whatsapp',
          recipient: inv.phone,
          body: `Reminder from Prime Printing: Invoice ${inv.invoice_number} (${inv.currency_code || 'MWK'} ${Number(inv.balance_due).toFixed(2)}) was due ${String(inv.due_date).slice(0, 10)}. Reply if you need a statement copy.`,
          provider: 'phase2_followup_queue',
        });

        await tx.query(
          `INSERT INTO customer_interactions (
             company_id, customer_id, interaction_type, direction, subject, body,
             status, related_entity_type, related_entity_id
           ) VALUES ($1,$2,'whatsapp','outbound',$3,$4,$5,'overdue_reminder',$6)`,
          [
            companyId,
            inv.customer_id,
            `Overdue reminder queued: ${inv.invoice_number}`,
            `Status: ${msg.status}. ${msg.error ? `Reason: ${msg.error}` : 'Awaiting provider dispatch or manual WhatsApp send.'}`,
            msg.status === 'failed' ? 'cancelled' : 'open',
            inv.id,
          ]
        );
        if (msg.status === 'failed') {
          result.skippedOptOutCount += 1;
        } else {
          result.overdueInvoicesQueued += 1;
        }
      }
    } catch (err: any) {
      result.errors.push(`overdue_reminder_sweep: ${err?.message || String(err)}`);
    }
  }

  return result;
}
