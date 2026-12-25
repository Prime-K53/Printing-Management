import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import * as aiService from './aiService.ts';
import * as aiProvider from './aiProvider.ts';
import { decryptSecret } from './secretCrypto.ts';

export type DraftTone = 'professional' | 'friendly' | 'formal' | 'concise' | 'apologetic' | 'persuasive';

export type DraftScenario =
  | 'invoice_email'
  | 'whatsapp_payment_reminder'
  | 'quote_followup'
  | 'customer_apology'
  | 'production_completion'
  | 'general';

export interface CustomerHealthReport {
  customerId: number;
  customerName: string;
  score: number;
  band: 'healthy' | 'watch' | 'at_risk';
  factors: Array<{
    factor: string;
    impact: number;
    evidence: string;
  }>;
  metrics: {
    totalInvoices: number;
    paidOnTimeOrClosed: number;
    overdueInvoices: number;
    overdueAmount: string;
    openBalance: string;
    creditLimit: string;
    daysSinceLastOrder: number | null;
    openQuotes: number;
    openDisputes: number;
    inboundReplies: number;
    outboundMessages: number;
  };
}

export interface NextBestActionRecommendation {
  id: string;
  action:
    | 'send_followup'
    | 'make_phone_call'
    | 'send_quote_reminder'
    | 'investigate_payment'
    | 'resolve_complaint'
    | 'contact_inactive_customer'
    | 'discuss_repeat_order'
    | 'escalate_issue';
  title: string;
  reason: string;
  supportingRecords: Array<{ type: string; id?: number; reference: string }>;
  confidence: 'high' | 'medium' | 'low';
  businessRelevance: string;
  urgency: 'low' | 'normal' | 'high' | 'urgent';
  sourceKind: 'ai_recommendation';
}

export interface ConversationIntelligenceResult {
  messageId: number;
  summary: string;
  intent: string;
  classification: 'enquiry' | 'complaint' | 'payment' | 'order' | 'quote' | 'general';
  isComplaint: boolean;
  complaintDetected: boolean;
  sentiment: 'positive' | 'neutral' | 'negative' | 'urgent';
  extractedFacts: string[];
  suggestedNextActions: string[];
  sourceMessageId: number;
  sourceMessageIds: number[];
  aiSource: 'llm' | 'deterministic_fallback';
  providerConfigured: boolean;
  generatedAt: string;
}

async function resolveActiveAiProvider(
  tx: Transaction,
  companyId: number
): Promise<aiProvider.AiProviderConfig | null> {
  const cfg = await aiService.getAiConfig(tx, companyId);
  if (!cfg.enabled || !cfg.hasApiKey || !cfg.provider || !cfg.modelName) {
    return null;
  }
  const rowRes = await tx.query<any>(
    `SELECT api_key_encrypted FROM ai_config WHERE company_id = $1 ORDER BY id DESC LIMIT 1`,
    [companyId]
  );
  const enc = rowRes.rows[0]?.api_key_encrypted;
  if (!enc) return null;
  const apiKey = decryptSecret(enc);
  if (!apiKey) return null;
  return {
    provider: cfg.provider as aiProvider.AiProvider,
    apiKey,
    modelName: cfg.modelName,
  };
}

async function gatherVerifiedCustomerContext(tx: Transaction, companyId: number, customerId: number) {
  const custRes = await tx.query<any>(
    `SELECT id, name, company_name, email, phone, credit_limit::text AS credit_limit,
            balance::text AS balance, COALESCE(do_not_contact, FALSE) AS do_not_contact
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  const customer = custRes.rows[0];

  const compRes = await tx.query<any>(`SELECT name, currency_symbol FROM companies WHERE id = $1 LIMIT 1`, [companyId]);
  const companyName = compRes.rows[0]?.name || 'PrintFlow';
  const currency = compRes.rows[0]?.currency_symbol || 'K';

  const invRes = await tx.query<any>(
    `SELECT id, invoice_number, invoice_date AS issue_date, due_date, status,
            total::text AS total_amount, COALESCE(amount_paid, 0)::text AS amount_paid
       FROM invoices WHERE company_id = $1 AND customer_id = $2
       ORDER BY invoice_date DESC LIMIT 10`,
    [companyId, customerId]
  );
  const quoteRes = await tx.query<any>(
    `SELECT id, quote_number, created_at AS issue_date, valid_until, status, total::text AS total_amount
       FROM quotes WHERE company_id = $1 AND customer_id = $2
       ORDER BY created_at DESC LIMIT 10`,
    [companyId, customerId]
  );
  const msgRes = await tx.query<any>(
    `SELECT id, direction, channel, status, subject, body, created_at
       FROM communications_messages WHERE company_id = $1 AND customer_id = $2
       ORDER BY created_at DESC LIMIT 10`,
    [companyId, customerId]
  );
  const payRes = await tx.query<any>(
    `SELECT id, payment_number, payment_date, amount::text AS amount
       FROM payments WHERE company_id = $1 AND customer_id = $2 AND is_voided = FALSE
       ORDER BY payment_date DESC LIMIT 5`,
    [companyId, customerId]
  );

  return {
    companyName,
    currency,
    customer,
    customerDisplayName: customer.company_name || customer.name || `Customer #${customerId}`,
    invoices: invRes.rows,
    quotes: quoteRes.rows,
    messages: msgRes.rows,
    payments: payRes.rows,
  };
}

function buildDeterministicDraft(input: {
  scenario: DraftScenario;
  tone: DraftTone;
  channel: 'email' | 'whatsapp' | 'sms';
  companyName: string;
  customerName: string;
  docRef?: string;
  amount?: string;
  dueDate?: string;
  customInstructions?: string;
}): { subject: string; body: string } {
  const greeting =
    input.tone === 'formal' ? `Dear ${input.customerName},` : input.tone === 'friendly' ? `Hi ${input.customerName}!` : `Hello ${input.customerName},`;
  const ref = input.docRef ? ` ${input.docRef}` : '';
  const amt = input.amount ? ` (${input.amount})` : '';
  const due = input.dueDate ? ` due on ${input.dueDate}` : '';

  let subject = `Update from ${input.companyName}`;
  let core = '';

  switch (input.scenario) {
    case 'invoice_email':
      subject = `Invoice${ref} from ${input.companyName}`;
      core = `Please find details for invoice${ref}${amt}${due}. Kindly confirm receipt and let us know if you need any clarification.`;
      break;
    case 'whatsapp_payment_reminder':
      subject = `Payment Reminder${ref}`;
      core = `This is a ${input.tone === 'persuasive' ? 'courteous priority' : 'friendly'} reminder regarding balance${ref}${amt}${due}. Please share your payment confirmation once settled.`;
      break;
    case 'quote_followup':
      subject = `Following up on Quotation${ref}`;
      core = `We are checking in regarding quotation${ref}${amt} from ${input.companyName}. We would be glad to answer questions or schedule production once approved.`;
      break;
    case 'customer_apology':
      subject = `Our Sincere Apologies${ref ? ` Regarding ${ref.trim()}` : ''}`;
      core = `Please accept our sincere apologies for the inconvenience experienced${ref ? ` with${ref}` : ''}. Our team is prioritizing resolution and will keep you updated until fully resolved.`;
      break;
    case 'production_completion':
      subject = `Ready for Collection —${ref || ' Your Print Order'}`;
      core = `Your print job${ref} is complete and ready for collection at ${input.companyName}.`;
      break;
    default:
      core = input.customInstructions || `Thank you for working with ${input.companyName}. Please let us know how we can assist you.`;
      break;
  }

  const signOff =
    input.channel === 'sms'
      ? ` — ${input.companyName}`
      : input.tone === 'concise'
      ? `\n\nRegards, ${input.companyName}`
      : `\n\nKind regards,\n${input.companyName}`;

  const body = input.channel === 'sms' ? `${greeting} ${core}${signOff}` : `${greeting}\n\n${core}${signOff}`;
  return { subject, body };
}

/**
 * AI Message Writer — reuses Prime Intelligence's configured provider,
 * prompt sanitization, token budget, and audit logging. Never invents financials.
 */
export async function generateMessageDraft(
  tx: Transaction,
  companyId: number,
  userId: number,
  input: {
    scenario: DraftScenario;
    tone: DraftTone;
    channel: 'email' | 'whatsapp' | 'sms';
    customerId?: number | null;
    relatedEntityType?: string | null;
    relatedEntityId?: number | null;
    customInstructions?: string | null;
  }
) {
  const safeInstructions = input.customInstructions
    ? aiProvider.sanitizePrompt(String(input.customInstructions))
    : { safe: true, sanitized: '' };
  if (!safeInstructions.safe) {
    throw new AccountingError(400, safeInstructions.reason || 'Unsafe prompt input rejected', 'PROMPT_REJECTED');
  }

  const ctx = input.customerId ? await gatherVerifiedCustomerContext(tx, companyId, Number(input.customerId)) : null;
  const compRes = await tx.query<any>(`SELECT name, currency_symbol FROM companies WHERE id = $1 LIMIT 1`, [companyId]);
  const companyName = ctx?.companyName || compRes.rows[0]?.name || 'PrintFlow';
  const currency = ctx?.currency || compRes.rows[0]?.currency_symbol || 'K';

  let verifiedDocRef = '';
  let verifiedAmount = '';
  let verifiedDue = '';
  const evidenceRefs: string[] = [];

  if (ctx) {
    evidenceRefs.push(`customer:${ctx.customer.id}`);
    if (input.relatedEntityType === 'invoice' && input.relatedEntityId) {
      const inv = ctx.invoices.find((i: any) => Number(i.id) === Number(input.relatedEntityId));
      if (inv) {
        verifiedDocRef = inv.invoice_number;
        const remaining = Math.max(0, Number(inv.total_amount) - Number(inv.amount_paid || 0));
        verifiedAmount = `${currency} ${remaining.toFixed(2)}`;
        verifiedDue = inv.due_date instanceof Date ? inv.due_date.toISOString().slice(0, 10) : inv.due_date ? String(inv.due_date).slice(0, 10) : '';
        evidenceRefs.push(`invoice:${inv.id}`);
      }
    } else if (input.relatedEntityType === 'quote' && input.relatedEntityId) {
      const q = ctx.quotes.find((x: any) => Number(x.id) === Number(input.relatedEntityId));
      if (q) {
        verifiedDocRef = q.quote_number;
        verifiedAmount = `${currency} ${Number(q.total_amount).toFixed(2)}`;
        verifiedDue = q.valid_until instanceof Date ? q.valid_until.toISOString().slice(0, 10) : q.valid_until ? String(q.valid_until).slice(0, 10) : '';
        evidenceRefs.push(`quote:${q.id}`);
      }
    } else if (input.scenario === 'whatsapp_payment_reminder' && Number(ctx.customer.balance || 0) > 0) {
      verifiedAmount = `${currency} ${Number(ctx.customer.balance).toFixed(2)}`;
    }
  }

  const providerCfg = await resolveActiveAiProvider(tx, companyId);
  const requestRef = `ai-draft-${Date.now()}`;

  if (providerCfg) {
    const messages = [
      {
        role: 'system' as const,
        content: `You are Prime Intelligence Communication Assistant for ${companyName}.
Draft a ${input.tone} ${input.channel} message for scenario "${input.scenario}".
STRICT GROUNDING RULES:
- Only use the verified ERP facts provided below. NEVER invent invoice numbers, balances, dates, or payment details.
- If a figure is missing, omit it or instruct the employee to verify it.
- Keep SMS concise (<300 chars).
- Return ONLY a JSON object: {"subject": "...", "body": "..."}`,
      },
      {
        role: 'user' as const,
        content: JSON.stringify({
          companyName,
          customerName: ctx?.customerDisplayName || 'Customer',
          verifiedDocRef: verifiedDocRef || null,
          verifiedAmount: verifiedAmount || null,
          verifiedDueDate: verifiedDue || null,
          customInstructions: safeInstructions.sanitized || null,
        }),
      },
    ];
    const reqUuid = crypto.randomUUID();
    const { attemptId } = await aiService.reserveAttempt(
      tx,
      companyId,
      reqUuid,
      1,
      providerCfg.provider,
      providerCfg.modelName,
      messages,
      512
    );
    try {
      const completion = await aiProvider.chatCompletion(providerCfg, messages, { maxOutputTokens: 512 });
      await aiService.settleAttempt(tx, companyId, attemptId, completion.usage, completion.requestId);

      let parsed: { subject?: string; body?: string } = {};
      try {
        const cleaned = completion.content.replace(/```json\s*|```/g, '').trim();
        parsed = JSON.parse(cleaned);
      } catch {
        parsed = { body: completion.content.trim() };
      }

      await aiService.writeAiAuditLog(
        tx,
        companyId,
        userId,
        'AI_COMM_DRAFT_GENERATED',
        `scenario=${input.scenario}, channel=${input.channel}, model=${completion.model}, refs=${evidenceRefs.join(',')}`
      );

      return {
        subject: parsed.subject || `Message from ${companyName}`,
        body: parsed.body || completion.content.trim(),
        tone: input.tone,
        scenario: input.scenario,
        aiGenerated: true,
        aiSource: 'llm' as const,
        providerConfigured: true,
        requestRef: reqUuid,
        traceRef: reqUuid,
        warnings: [],
        evidenceRefs,
        model: completion.model,
      };
    } catch (err: any) {
      await aiService.recordProviderFailure(tx, companyId, attemptId, false, err?.message || String(err));
      if (err instanceof AccountingError && err.statusCode === 429) throw err;
      // Fall through cleanly to deterministic grounded template on provider error
    }
  }

  const fallback = buildDeterministicDraft({
    scenario: input.scenario,
    tone: input.tone,
    channel: input.channel,
    companyName,
    customerName: ctx?.customerDisplayName || 'Customer',
    docRef: verifiedDocRef || undefined,
    amount: verifiedAmount || undefined,
    dueDate: verifiedDue || undefined,
    customInstructions: safeInstructions.sanitized || undefined,
  });

  await aiService.writeAiAuditLog(
    tx,
    companyId,
    userId,
    'AI_COMM_DRAFT_FALLBACK',
    `scenario=${input.scenario}, channel=${input.channel}, providerConfigured=${Boolean(providerCfg)}`
  );

  return {
    subject: fallback.subject,
    body: fallback.body,
    tone: input.tone,
    scenario: input.scenario,
    aiGenerated: true,
    aiSource: 'deterministic_fallback' as const,
    providerConfigured: Boolean(providerCfg),
    requestRef,
    traceRef: requestRef,
    warnings: providerCfg ? [] : ['No LLM provider key configured — generated deterministic ERP-grounded draft.'],
    evidenceRefs,
    model: null,
  };
}

/**
 * AI Reply Assistant — analyzes incoming message against verified ERP records.
 * Never fabricates missing facts; explicitly flags items requiring employee investigation.
 */
export async function suggestReplyForMessage(
  tx: Transaction,
  companyId: number,
  userId: number,
  messageId: number,
  tone: DraftTone = 'professional'
) {
  const msgRes = await tx.query<any>(
    `SELECT * FROM communications_messages WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, messageId]
  );
  if (msgRes.rows.length === 0) throw new AccountingError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  const msg = msgRes.rows[0];

  const needsInvestigation: string[] = [];
  let ctx: Awaited<ReturnType<typeof gatherVerifiedCustomerContext>> | null = null;
  if (msg.customer_id) {
    ctx = await gatherVerifiedCustomerContext(tx, companyId, Number(msg.customer_id));
  } else {
    needsInvestigation.push('Sender is not matched to a verified customer account — verify identity before sharing account details.');
  }

  const lower = String(msg.body || '').toLowerCase();
  if (/refund|discount|credit\s*note|waive/.test(lower)) {
    needsInvestigation.push('Customer mentions a financial concession/refund — requires human review and manager approval before committing.');
  }
  if (/delivery|courier|dispatch|where.*order|collect/.test(lower)) {
    needsInvestigation.push('Verify live production & delivery dispatch status before promising a collection time.');
  }

  const balanceNum = ctx ? Number(ctx.customer.balance || 0) : null;
  const openInvs = ctx ? ctx.invoices.filter((i: any) => !['paid', 'void', 'cancelled'].includes(i.status)) : [];
  const latestPayment = ctx?.payments[0] || null;

  const providerCfg = await resolveActiveAiProvider(tx, companyId);
  if (providerCfg && ctx) {
    const messages = [
      {
        role: 'system' as const,
        content: `You are Prime Intelligence Reply Assistant. Suggest a ${tone} reply to the customer's inbound message using ONLY the verified ERP facts below. Never invent missing information. If something requires verification, state it clearly inside "needsInvestigation". Return ONLY JSON: {"suggestedReply": "...", "needsInvestigation": ["..."]}.`,
      },
      {
        role: 'user' as const,
        content: JSON.stringify({
          inboundMessage: msg.body,
          customerName: ctx.customerDisplayName,
          openBalance: `${ctx.currency} ${balanceNum?.toFixed(2) ?? '0.00'}`,
          openInvoices: openInvs.slice(0, 5).map((i: any) => ({
            number: i.invoice_number,
            status: i.status,
            total: i.total_amount,
            paid: i.amount_paid,
            due: i.due_date,
          })),
          latestPayment: latestPayment
            ? { number: latestPayment.payment_number, date: latestPayment.payment_date, amount: latestPayment.amount }
            : null,
        }),
      },
    ];
    const reqUuid = crypto.randomUUID();
    const { attemptId } = await aiService.reserveAttempt(
      tx,
      companyId,
      reqUuid,
      1,
      providerCfg.provider,
      providerCfg.modelName,
      messages,
      512
    );
    try {
      const completion = await aiProvider.chatCompletion(providerCfg, messages, { maxOutputTokens: 512 });
      await aiService.settleAttempt(tx, companyId, attemptId, completion.usage, completion.requestId);
      const cleaned = completion.content.replace(/```json\s*|```/g, '').trim();
      const parsed = JSON.parse(cleaned);
      await aiService.writeAiAuditLog(tx, companyId, userId, 'AI_REPLY_SUGGESTED', `messageId=${messageId}`);
      const mergedNotes = [
        ...needsInvestigation,
        ...(Array.isArray(parsed.needsInvestigation) ? parsed.needsInvestigation.map(String) : []),
      ];
      const replyText = String(parsed.suggestedReply || '');
      return {
        messageId,
        reply: replyText,
        suggestedReply: replyText,
        tone,
        needsHumanInvestigation: mergedNotes.length > 0,
        investigationNotes: mergedNotes,
        needsInvestigation: mergedNotes,
        supportingRecords: [
          ...(ctx ? [{ type: 'customer', id: Number(ctx.customer.id), reference: ctx.customerDisplayName }] : []),
          ...openInvs.slice(0, 3).map((i: any) => ({ type: 'invoice', id: Number(i.id), reference: i.invoice_number })),
        ],
        aiSource: 'llm' as const,
        providerConfigured: true,
        traceRef: reqUuid,
      };
    } catch (err: any) {
      await aiService.recordProviderFailure(tx, companyId, attemptId, false, err?.message || String(err));
      if (err instanceof AccountingError && err.statusCode === 429) throw err;
      // fall through
    }
  }

  let suggestedReply = ctx
    ? `Hello ${ctx.customerDisplayName}, thank you for reaching out to ${ctx.companyName}. We have received your message and are reviewing your account.`
    : `Hello, thank you for reaching out. Could you please confirm your company name or invoice number so our team can assist you?`;

  if (ctx && /balance|owe|statement|invoice|pay/.test(lower)) {
    suggestedReply = `Hello ${ctx.customerDisplayName}, thank you for your message. According to our records, your current account balance is ${ctx.currency} ${balanceNum?.toFixed(2) ?? '0.00'}${openInvs.length > 0 ? ` across ${openInvs.length} open invoice(s)` : ''}.${latestPayment ? ` Your latest recorded payment is ${latestPayment.payment_number} (${ctx.currency} ${latestPayment.amount}).` : ''} Please let us know if you need a full statement.`;
  }

  return {
    messageId,
    reply: suggestedReply,
    suggestedReply,
    tone,
    needsHumanInvestigation: needsInvestigation.length > 0,
    investigationNotes: needsInvestigation,
    needsInvestigation,
    supportingRecords: [
      ...(ctx ? [{ type: 'customer', id: Number(ctx.customer.id), reference: ctx.customerDisplayName }] : []),
      ...openInvs.slice(0, 3).map((i: any) => ({ type: 'invoice', id: Number(i.id), reference: i.invoice_number })),
    ],
    aiSource: 'deterministic_fallback' as const,
    providerConfigured: Boolean(providerCfg),
    traceRef: `ai-reply-${messageId}-${Date.now()}`,
  };
}

/**
 * Conversation Intelligence — intent, classification, sentiment, complaint detection,
 * extracted facts, and next actions. Never overwrites the original customer message!
 */
export async function analyzeConversationMessage(
  tx: Transaction,
  companyId: number,
  userId: number,
  messageId: number
): Promise<ConversationIntelligenceResult> {
  const msgRes = await tx.query<any>(
    `SELECT * FROM communications_messages WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, messageId]
  );
  if (msgRes.rows.length === 0) throw new AccountingError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  const msg = msgRes.rows[0];
  const text = String(msg.body || '');
  const lower = text.toLowerCase();

  const isComplaint = /complain|wrong|damaged|poor|late|terrible|disappoint|unacceptable|mistake|refund|broken/.test(lower);
  const isUrgent = /urgent|asap|immediately|today|deadline|overdue/.test(lower);
  const isPositive = /thank|great|awesome|perfect|appreciate|excellent|good job|well done/.test(lower);

  let classification: ConversationIntelligenceResult['classification'] = 'general';
  let intent = 'general_message';
  if (isComplaint) {
    classification = 'complaint';
    intent = 'report_issue_or_complaint';
  } else if (/pay|receipt|transfer|deposit|invoice|balance|statement/.test(lower)) {
    classification = 'payment';
    intent = 'billing_or_payment_enquiry';
  } else if (/quote|quotation|price|cost|estimate/.test(lower)) {
    classification = 'quote';
    intent = 'pricing_or_quote_request';
  } else if (/order|print|copies|deliver|ready|collect/.test(lower)) {
    classification = 'order';
    intent = 'order_or_delivery_status';
  } else if (/\?|how|when|can you|do you/.test(lower)) {
    classification = 'enquiry';
    intent = 'customer_enquiry';
  }

  const sentiment: ConversationIntelligenceResult['sentiment'] = isComplaint
    ? isUrgent
      ? 'urgent'
      : 'negative'
    : isPositive
    ? 'positive'
    : isUrgent
    ? 'urgent'
    : 'neutral';

  const docMatches = text.match(/\b(?:INV|QT|SO|DN|CM|PAY|ADV)[-\s]?\d{2,}\b/gi) || [];
  const extractedFacts = [
    ...docMatches.map(m => `Referenced document: ${m}`),
    ...(isUrgent ? ['Urgency indicator detected in message'] : []),
  ];

  const suggestedNextActions: string[] = [];
  if (isComplaint) suggestedNextActions.push('Escalate to account manager and create a complaint follow-up reminder.');
  if (classification === 'payment') suggestedNextActions.push('Verify payment receipt and customer statement balance before replying.');
  if (classification === 'quote') suggestedNextActions.push('Prepare or follow up on quotation draft.');
  if (classification === 'order') suggestedNextActions.push('Check production job / delivery note status.');
  if (suggestedNextActions.length === 0) suggestedNextActions.push('Review message and send a timely reply.');

  const result: ConversationIntelligenceResult = {
    messageId,
    summary: text.length > 160 ? `${text.slice(0, 157)}...` : text,
    intent,
    classification,
    isComplaint,
    complaintDetected: isComplaint,
    sentiment,
    extractedFacts,
    suggestedNextActions,
    sourceMessageId: messageId,
    sourceMessageIds: [messageId],
    aiSource: 'deterministic_fallback',
    providerConfigured: Boolean(await resolveActiveAiProvider(tx, companyId)),
    generatedAt: new Date().toISOString(),
  };

  // Store analysis inside ai_metadata_json ONLY — never mutates original message body!
  await tx.query(
    `UPDATE communications_messages
        SET ai_metadata_json = jsonb_set(COALESCE(ai_metadata_json, '{}'::JSONB), '{intelligence}', $3::JSONB, TRUE),
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, messageId, JSON.stringify(result)]
  );
  await aiService.writeAiAuditLog(tx, companyId, userId, 'AI_CONVERSATION_ANALYZED', `messageId=${messageId}, intent=${intent}, sentiment=${sentiment}`);

  return result;
}

/**
 * Explainable Customer Health Score + Predictive Signals (verifiable ERP factors only).
 */
export async function getCustomerHealthAndRecommendations(
  tx: Transaction,
  companyId: number,
  customerId: number
): Promise<{
  health: CustomerHealthReport;
  recommendations: NextBestActionRecommendation[];
}> {
  const ctx = await gatherVerifiedCustomerContext(tx, companyId, customerId);
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);

  let overdueInvoices = 0;
  let overdueAmount = 0;
  let paidCount = 0;
  let lastOrderDate: string | null = null;

  for (const inv of ctx.invoices) {
    const issueIso = inv.issue_date instanceof Date ? inv.issue_date.toISOString().slice(0, 10) : String(inv.issue_date || '').slice(0, 10);
    const dueIso = inv.due_date instanceof Date ? inv.due_date.toISOString().slice(0, 10) : String(inv.due_date || '').slice(0, 10);
    if (issueIso && (!lastOrderDate || issueIso > lastOrderDate)) {
      lastOrderDate = issueIso;
    }
    const rem = Math.max(0, Number(inv.total_amount) - Number(inv.amount_paid || 0));
    if (inv.status === 'paid' || rem <= 0.01) {
      paidCount += 1;
    } else if (dueIso && dueIso < todayIso) {
      overdueInvoices += 1;
      overdueAmount += rem;
    }
  }

  const daysSinceLastOrder = lastOrderDate
    ? Math.max(0, Math.floor((now.getTime() - new Date(`${lastOrderDate}T00:00:00Z`).getTime()) / 86_400_000))
    : null;

  const openQuotes = ctx.quotes.filter((q: any) => ['sent', 'open', 'draft'].includes(q.status));
  const openComplaints = ctx.messages.filter(
    (m: any) => m.direction === 'inbound' && /complain|wrong|damaged|late|poor/.test(String(m.body || '').toLowerCase())
  );
  const inboundCount = ctx.messages.filter((m: any) => m.direction === 'inbound').length;
  const outboundCount = ctx.messages.filter((m: any) => m.direction === 'outbound').length;

  let score = 75;
  const factors: CustomerHealthReport['factors'] = [];

  if (overdueInvoices > 0) {
    const penalty = Math.min(35, overdueInvoices * 12);
    score -= penalty;
    factors.push({
      factor: 'Overdue Invoices',
      impact: -penalty,
      evidence: `${overdueInvoices} overdue invoice(s) totaling ${ctx.currency} ${overdueAmount.toFixed(2)}`,
    });
  } else if (paidCount > 0) {
    score += 10;
    factors.push({
      factor: 'Timely Payment History',
      impact: 10,
      evidence: `${paidCount} paid/settled invoice(s), 0 overdue`,
    });
  }

  if (daysSinceLastOrder != null && daysSinceLastOrder > 60) {
    score -= 15;
    factors.push({
      factor: 'Inactivity Risk',
      impact: -15,
      evidence: `No invoice recorded in the last ${daysSinceLastOrder} days`,
    });
  } else if (daysSinceLastOrder != null && daysSinceLastOrder <= 30) {
    score += 10;
    factors.push({
      factor: 'Recent Activity',
      impact: 10,
      evidence: `Last invoice ${daysSinceLastOrder} day(s) ago`,
    });
  }

  if (openComplaints.length > 0) {
    const penalty = Math.min(20, openComplaints.length * 10);
    score -= penalty;
    factors.push({
      factor: 'Open Complaint Signals',
      impact: -penalty,
      evidence: `${openComplaints.length} recent inbound message(s) contain complaint indicators`,
    });
  }

  score = Math.max(0, Math.min(100, score));
  const band: CustomerHealthReport['band'] = score >= 75 ? 'healthy' : score >= 50 ? 'watch' : 'at_risk';

  const recommendations: NextBestActionRecommendation[] = [];

  if (openComplaints.length > 0) {
    recommendations.push({
      id: `nba:complaint:${customerId}`,
      action: 'resolve_complaint',
      title: 'Address open customer complaint',
      reason: `${openComplaints.length} recent inbound message(s) mention an issue or complaint.`,
      supportingRecords: openComplaints.slice(0, 3).map((m: any) => ({
        type: 'communication',
        id: Number(m.id),
        reference: `MSG #${m.id}`,
      })),
      confidence: 'high',
      businessRelevance: 'Retain customer trust and prevent churn.',
      urgency: 'urgent',
      sourceKind: 'ai_recommendation',
    });
  }

  if (overdueInvoices > 0) {
    recommendations.push({
      id: `nba:overdue:${customerId}`,
      action: 'investigate_payment',
      title: 'Follow up on overdue balance',
      reason: `${overdueInvoices} invoice(s) past due (${ctx.currency} ${overdueAmount.toFixed(2)}).`,
      supportingRecords: ctx.invoices
        .filter((i: any) => i.due_date && String(i.due_date).slice(0, 10) < todayIso && !['paid', 'void'].includes(i.status))
        .slice(0, 3)
        .map((i: any) => ({ type: 'invoice', id: Number(i.id), reference: i.invoice_number })),
      confidence: 'high',
      businessRelevance: 'Protect cash flow and receivables aging.',
      urgency: 'high',
      sourceKind: 'ai_recommendation',
    });
  }

  if (openQuotes.length > 0) {
    recommendations.push({
      id: `nba:quote:${customerId}`,
      action: 'send_quote_reminder',
      title: 'Follow up on open quotation',
      reason: `${openQuotes.length} open quotation(s) awaiting customer response.`,
      supportingRecords: openQuotes.slice(0, 3).map((q: any) => ({
        type: 'quote',
        id: Number(q.id),
        reference: q.quote_number,
      })),
      confidence: 'high',
      businessRelevance: 'Accelerate quote-to-order conversion.',
      urgency: 'normal',
      sourceKind: 'ai_recommendation',
    });
  }

  if (daysSinceLastOrder != null && daysSinceLastOrder > 60) {
    recommendations.push({
      id: `nba:inactive:${customerId}`,
      action: 'contact_inactive_customer',
      title: 'Re-engage inactive customer',
      reason: `No new invoice recorded in ${daysSinceLastOrder} days.`,
      supportingRecords: [{ type: 'customer', id: customerId, reference: ctx.customerDisplayName }],
      confidence: 'medium',
      businessRelevance: 'Recover repeat print order volume.',
      urgency: 'normal',
      sourceKind: 'ai_recommendation',
    });
  } else if (paidCount >= 2 && openQuotes.length === 0) {
    recommendations.push({
      id: `nba:repeat:${customerId}`,
      action: 'discuss_repeat_order',
      title: 'Check in on upcoming repeat print order',
      reason: `Active repeat customer (${paidCount} settled invoices) with no open quotes.`,
      supportingRecords: [{ type: 'customer', id: customerId, reference: ctx.customerDisplayName }],
      confidence: 'medium',
      businessRelevance: 'Grow recurring account revenue.',
      urgency: 'low',
      sourceKind: 'ai_recommendation',
    });
  }

  return {
    health: {
      customerId,
      customerName: ctx.customerDisplayName,
      score,
      band,
      factors,
      metrics: {
        totalInvoices: ctx.invoices.length,
        paidOnTimeOrClosed: paidCount,
        overdueInvoices,
        overdueAmount: overdueAmount.toFixed(2),
        openBalance: Number(ctx.customer.balance || 0).toFixed(2),
        creditLimit: Number(ctx.customer.credit_limit || 0).toFixed(2),
        daysSinceLastOrder,
        openQuotes: openQuotes.length,
        openDisputes: openComplaints.length,
        inboundReplies: inboundCount,
        outboundMessages: outboundCount,
      },
    },
    recommendations,
  };
}
