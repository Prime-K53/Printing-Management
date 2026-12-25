import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { Transaction } from '@electric-sql/pglite';
import * as commsService from '../services/communicationsService.ts';
import * as aiCommsService from '../services/aiCommunicationsService.ts';
import { validateTwilioSignature, twilioRequestUrl } from '../services/twilioSignature.ts';
import { logger } from '../logger.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Communications Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function parsePositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function createCommunicationsRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requireReadOrWrite, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  // Twilio delivery status webhook (public, signature-verified)
  router.post('/communications/webhooks/twilio', async (req: Request, res: Response) => {
    const ok = validateTwilioSignature({
      url: twilioRequestUrl(req),
      form: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
      signature: (req.get('x-twilio-signature') as string) || null,
      authToken: db.config.twilioAuthToken,
      isProduction: db.config.isProduction,
    });
    if (!ok) {
      return res.status(403).json({ error: 'Invalid Twilio signature' });
    }

    const sid = (req.body?.MessageSid as string) || null;
    const status = commsService.normalizeProviderStatus(req.body?.MessageStatus);
    const providerEventId =
      (req.body?.EventSid as string) ||
      (sid && status ? `twilio:${sid}:${status}` : null);
    if (sid && status) {
      try {
        await db.withSystemDb((tx: Transaction) =>
          commsService.recordReceiptByProviderMessageId(
            tx,
            sid,
            status,
            (req.body?.ErrorMessage as string) || null,
            providerEventId
          )
        );
      } catch (err) {
        logger.error('twilio_receipt_failed', { error: (err as any)?.message || String(err) });
      }
    }
    return res.status(200).json({ received: true });
  });

  // Twilio inbound SMS/WhatsApp webhook (public, signature-verified)
  router.post('/communications/webhooks/twilio/inbound', async (req: Request, res: Response) => {
    const ok = validateTwilioSignature({
      url: twilioRequestUrl(req),
      form: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
      signature: (req.get('x-twilio-signature') as string) || null,
      authToken: db.config.twilioAuthToken,
      isProduction: db.config.isProduction,
    });
    if (!ok) {
      return res.status(403).json({ error: 'Invalid Twilio signature' });
    }

    const fromRaw = String(req.body?.From || '').trim();
    const toRaw = String(req.body?.To || '').trim();
    const bodyText = String(req.body?.Body || '').trim();
    const sid = (req.body?.MessageSid as string) || null;
    if (!fromRaw || !bodyText) {
      return res.status(200).json({ received: true, ignored: true });
    }
    const isWhatsApp = fromRaw.toLowerCase().startsWith('whatsapp:') || toRaw.toLowerCase().startsWith('whatsapp:');
    const sender = fromRaw.replace(/^whatsapp:/i, '').trim();
    const recipient = toRaw.replace(/^whatsapp:/i, '').trim() || 'inbound';
    const channel: commsService.CommunicationChannel = isWhatsApp ? 'whatsapp' : 'sms';

    try {
      const targetCompanyId = await db.withSystemDb(async (tx: Transaction) => {
        const companyIdParam = parsePositiveInt(req.query.companyId);
        if (companyIdParam) return companyIdParam;
        const envFrom = (isWhatsApp ? db.config.twilioWhatsAppFrom : db.config.twilioFromNumber) || '';
        const normTo = recipient.replace(/\D/g, '').slice(-9);
        if (normTo && envFrom && envFrom.replace(/\D/g, '').slice(-9) === normTo) {
          const cRes = await tx.query<{ id: number }>(
            `SELECT id FROM companies WHERE is_active = TRUE ORDER BY id ASC LIMIT 1`
          );
          if (cRes.rows[0]) return Number(cRes.rows[0].id);
        }
        // Fallback: match the company that owns the customer or contact phone
        if (sender.replace(/\D/g, '').length >= 7) {
          const tail = sender.replace(/\D/g, '').slice(-9);
          const m = await tx.query<{ company_id: number }>(
            `SELECT DISTINCT company_id FROM (
               SELECT company_id FROM customers WHERE phone IS NOT NULL AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 9) = $1
               UNION
               SELECT company_id FROM customer_contacts WHERE phone IS NOT NULL AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 9) = $1
             ) t LIMIT 2`,
            [tail]
          );
          if (m.rows.length === 1) return Number(m.rows[0].company_id);
          if (m.rows.length > 1) return null; // ambiguous across companies — do not leak to wrong company
        }
        const active = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE is_active = TRUE ORDER BY id ASC LIMIT 2`);
        return active.rows.length === 1 ? Number(active.rows[0].id) : null;
      });

      if (targetCompanyId) {
        await db.withCompanyDb(targetCompanyId, (tx: Transaction) =>
          commsService.ingestInboundMessage(tx, targetCompanyId, {
            channel,
            sender,
            recipient,
            body: bodyText,
            provider: 'twilio',
            providerMessageId: sid,
            payload: { from: fromRaw, to: toRaw, messageSid: sid },
          })
        );
      }
    } catch (err) {
      logger.error('twilio_inbound_failed', { error: (err as any)?.message || String(err) });
    }
    return res.status(200).json({ received: true });
  });

  router.use('/communications', requireAuth, csrfProtection);
  router.use('/communications', requireReadOrWrite('communications:read', 'communications:write'));
  // Diamond AI drafting/insights inside communications.
  router.use(
    ['/communications/ai', '/communications/customers/:customerId/ai-insights'],
    requireEntitlement('ai.intelligence')
  );
  // Gold communications messaging; universal consent & suppression lists remain ALWAYS accessible.
  const commsEntitlementGuard = requireEntitlement('communications.messaging');
  router.use('/communications', (req: Request, res: Response, next) => {
    const p = req.path.toLowerCase();
    if (
      p === '/consents' ||
      p.startsWith('/consents/') ||
      p === '/suppressions' ||
      p.startsWith('/suppressions/')
    ) {
      return next();
    }
    return commsEntitlementGuard(req, res, next);
  });

  // ─── Provider configuration status (honest readiness reporting) ─────
  router.get('/communications/providers', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const policy = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.getCommunicationPolicy(tx, auth.companyId)
      );
      return res.json({
        providers: commsService.getProviderStatuses(db.config),
        defaultDeliveryMode: policy.defaultDeliveryMode,
        deviceAssistedEnabled: policy.deviceAssistedEnabled,
        providerDeliveryEnabled: policy.providerDeliveryEnabled,
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Company Communication Policy (Mode A default / Mode B optional) ─
  router.get('/communications/policy', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const policy = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.getCommunicationPolicy(tx, auth.companyId)
      );
      return res.json({ policy });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.put(
    '/communications/policy',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const payload = req.body?.policy || req.body || {};
        const policy = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          commsService.saveCommunicationPolicy(tx, auth.companyId, payload, auth.userId)
        );
        return res.json({ policy });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Device-Assisted Messaging Handoff (Mode A Default) ─────────────
  router.post('/communications/device-handoff/prepare', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const b = req.body || {};
      if (!b.channel || !b.recipient || !b.body) {
        return res.status(400).json({ error: 'channel, recipient and body are required' });
      }
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.prepareDeviceHandoff(
          tx,
          auth.companyId,
          {
            channel: String(b.channel).toLowerCase() as 'whatsapp' | 'sms' | 'email',
            recipient: String(b.recipient),
            cc: b.cc ?? null,
            subject: b.subject ?? null,
            body: String(b.body),
            category: b.category || 'operational',
            purpose: b.purpose || 'general',
            customerId: parsePositiveInt(b.customerId),
            contactId: parsePositiveInt(b.contactId),
            relatedEntityType: b.relatedEntityType ?? null,
            relatedEntityId: parsePositiveInt(b.relatedEntityId),
            relatedReminderId: parsePositiveInt(b.relatedReminderId),
            templateId: parsePositiveInt(b.templateId),
            idempotencyKey: b.idempotencyKey ?? null,
            hasDocument: Boolean(b.hasDocument),
            platform: b.platform,
            aiGenerated: Boolean(b.aiGenerated),
            aiRequestRef: b.aiRequestRef ?? null,
          },
          auth.userId
        )
      );
      return res.status(201).json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/messages/:id/handoff', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      if (!messageId) return res.status(400).json({ error: 'Valid message id is required' });
      const action = String(req.body?.action || '').trim();
      if (
        ![
          'handed_off',
          'user_confirmed_sent',
          'cancelled',
          'unknown',
          'fallback_copied',
          'pdf_downloaded',
        ].includes(action)
      ) {
        return res.status(400).json({ error: 'Valid handoff action is required' });
      }
      const message = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.recordDeviceHandoffEvent(
          tx,
          auth.companyId,
          messageId,
          action as commsService.DeviceHandoffAction,
          {
            detail: req.body?.detail ? String(req.body.detail) : null,
            platform: req.body?.platform,
            actorUserId: auth.userId,
          }
        )
      );
      return res.json({ message });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/handoffs/expire-stale', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.expireStaleDeviceHandoffs(tx, auth.companyId)
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Consents & Suppressions ────────────────────────────────────────
  router.get('/communications/consents', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveInt(req.query.customerId) ?? undefined;
      return res.json({
        consents: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          commsService.listConsents(tx, auth.companyId, customerId)
        ),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/consents', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      if (!req.body?.customerId || !req.body?.channel || !req.body?.consentType) {
        return res.status(400).json({ error: 'customerId, channel, and consentType are required' });
      }
      return res.status(201).json({
        consent: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          commsService.createConsent(tx, auth.companyId, req.body, auth.userId)
        ),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/communications/suppressions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      return res.json({
        suppressions: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          commsService.listSuppressions(tx, auth.companyId)
        ),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/suppressions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      if (!req.body?.channel || !req.body?.recipient) {
        return res.status(400).json({ error: 'channel and recipient are required' });
      }
      return res.status(201).json({
        suppression: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          commsService.createSuppression(tx, auth.companyId, req.body)
        ),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/communications/suppressions/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = parsePositiveInt(req.params.id);
      if (!id) return res.status(400).json({ error: 'Valid suppression id is required' });
      const deleted = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.removeSuppression(tx, auth.companyId, id)
      );
      if (!deleted) return res.status(404).json({ error: 'Suppression not found' });
      return res.json({ deleted: true });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Central Send & Message Lifecycle ───────────────────────────────
  router.post('/communications/send', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const body = req.body || {};
      const { channel, recipient, body: msgBody } = body;
      if (!channel || !recipient || !msgBody) {
        return res.status(400).json({ error: 'channel, recipient and body are required' });
      }
      if (!['sms', 'whatsapp', 'email'].includes(String(channel))) {
        return res.status(400).json({ error: 'channel must be sms, whatsapp, or email' });
      }
      const message = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.queueMessage(tx, auth.companyId, {
          channel,
          recipient,
          body: String(msgBody),
          subject: body.subject ?? null,
          category: body.category || 'operational',
          purpose: body.purpose || 'general',
          customerId: parsePositiveInt(body.customerId),
          contactId: parsePositiveInt(body.contactId),
          relatedEntityType: body.relatedEntityType ?? null,
          relatedEntityId: parsePositiveInt(body.relatedEntityId),
          relatedReminderId: parsePositiveInt(body.relatedReminderId),
          campaignId: parsePositiveInt(body.campaignId),
          templateId: parsePositiveInt(body.templateId),
          attachmentRefs: Array.isArray(body.attachmentRefs) ? body.attachmentRefs : [],
          provider: body.provider ?? null,
          providerMessageId: body.providerMessageId ?? null,
          status: body.status === 'draft' ? 'draft' : undefined,
          scheduledFor: body.scheduledFor ?? null,
          idempotencyKey: body.idempotencyKey ?? null,
          parentMessageId: parsePositiveInt(body.parentMessageId),
          aiGenerated: Boolean(body.aiGenerated),
          aiRequestRef: body.aiRequestRef ?? null,
          aiMetadata: body.aiMetadata && typeof body.aiMetadata === 'object' ? body.aiMetadata : undefined,
          createdBy: auth.userId,
        })
      );

      // Don't dispatch drafts, blocked messages, or future scheduled messages
      const isFutureScheduled =
        message.scheduledFor && new Date(message.scheduledFor).getTime() > Date.now() + 5000;
      const shouldDispatchNow =
        message.status === 'queued' &&
        !isFutureScheduled &&
        (message.approvalStatus === 'not_required' || message.approvalStatus === 'approved');

      if (shouldDispatchNow) {
        const adapterConfigured = commsService.getChannelAdapter(channel).getStatus(db.config).configured;
        if (channel === 'sms' || channel === 'whatsapp' || adapterConfigured) {
          const dispatched = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
            commsService.dispatchQueuedMessage(tx, auth.companyId, message.id, db.config, auth.userId)
          );
          return res.status(201).json({ message: dispatched });
        }
      }
      return res.status(201).json({ message });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/communications/messages', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const sectionRaw = String(req.query.section || 'all');
      const section = ['all', 'inbox', 'outbox', 'scheduled', 'drafts', 'failed'].includes(sectionRaw)
        ? (sectionRaw as commsService.MessageFilterOptions['section'])
        : 'all';
      const messages = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.listMessagesFiltered(tx, auth.companyId, {
          section,
          channel: req.query.channel ? String(req.query.channel) : undefined,
          customerId: parsePositiveInt(req.query.customerId) ?? undefined,
          entityType: req.query.entityType ? String(req.query.entityType) : undefined,
          entityId: parsePositiveInt(req.query.entityId) ?? undefined,
          category: req.query.category ? String(req.query.category) : undefined,
          status: req.query.status ? String(req.query.status) : undefined,
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
          assignedToUserId: parsePositiveInt(req.query.assignedToUserId) ?? undefined,
          limit: Number(req.query.limit || 100),
        })
      );
      return res.json({ messages });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/communications/messages/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      if (!messageId) return res.status(400).json({ error: 'Valid message id is required' });
      const detail = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.getMessageDetail(tx, auth.companyId, messageId)
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/messages/:id/state', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      const status = String(req.body?.status || '').trim() as commsService.CommunicationStatus;
      if (!messageId) {
        return res.status(400).json({ error: 'Valid message id is required' });
      }
      if (
        ![
          'draft',
          'queued',
          'prepared',
          'whatsapp_opened',
          'handed_off',
          'user_confirmed_sent',
          'unknown',
          'sent',
          'cancelled',
          'failed',
        ].includes(status)
      ) {
        return res.status(400).json({ error: 'Valid communication status is required' });
      }
      const message = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.updateMessageState(
          tx,
          auth.companyId,
          messageId,
          status,
          req.body?.failureReason ? String(req.body.failureReason) : null,
          auth.userId
        )
      );
      return res.json({ message });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/messages/:id/retry', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      if (!messageId) return res.status(400).json({ error: 'Valid message id is required' });
      const message = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.retryMessage(tx, auth.companyId, messageId, db.config, auth.userId)
      );
      return res.json({ message });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/messages/:id/assign', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      if (!messageId) return res.status(400).json({ error: 'Valid message id is required' });
      const assignedToUserId =
        req.body?.assignedToUserId === null || req.body?.assignedToUserId === ''
          ? null
          : parsePositiveInt(req.body?.assignedToUserId);
      const message = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.assignMessage(tx, auth.companyId, messageId, assignedToUserId, auth.userId)
      );
      return res.json({ message });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/messages/:id/resolve', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      if (!messageId) return res.status(400).json({ error: 'Valid message id is required' });
      const resolved = req.body?.resolved !== false;
      const message = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.resolveMessage(tx, auth.companyId, messageId, resolved, auth.userId)
      );
      return res.json({ message });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/messages/:id/resolve-customer', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      const customerId = parsePositiveInt(req.body?.customerId);
      if (!messageId || !customerId) {
        return res.status(400).json({ error: 'Valid message id and customerId are required' });
      }
      const contactId = parsePositiveInt(req.body?.contactId);
      const message = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.resolveInboundCustomer(tx, auth.companyId, messageId, customerId, contactId, auth.userId)
      );
      return res.json({ message });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Category-aware Recipients & Consolidated Customer Timeline ─────
  router.get('/communications/customers/:customerId/recipients', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveInt(req.params.customerId);
      if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
      const categoryRaw = String(req.query.category || 'operational');
      const category = ['transactional', 'operational', 'marketing', 'internal'].includes(categoryRaw)
        ? (categoryRaw as commsService.CommunicationCategory)
        : 'operational';
      const purpose = String(req.query.purpose || 'general');
      const info = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.resolveCustomerRecipients(tx, auth.companyId, customerId, category, purpose)
      );
      return res.json(info);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/communications/customers/:customerId/timeline', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveInt(req.params.customerId);
      if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
      const filterRaw = String(req.query.filter || 'all');
      const filter = ['all', 'communications', 'transactions', 'reminders', 'interactions', 'marketing'].includes(filterRaw)
        ? (filterRaw as commsService.TimelineFilter)
        : 'all';
      const timeline = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.getCustomerCommunicationTimeline(
          tx,
          auth.companyId,
          customerId,
          filter,
          Number(req.query.limit || 120)
        )
      );
      return res.json({ timeline });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Templates & Cost Summary ───────────────────────────────────────
  router.get('/communications/templates', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const templates = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.listTemplates(tx, auth.companyId)
      );
      return res.json({ templates });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/templates', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const { name, channel, body, category, purpose, subject, requiresApproval } = req.body || {};
      if (!name || !channel || !body) {
        return res.status(400).json({ error: 'name, channel and body are required' });
      }
      const template = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.createTemplate(tx, auth.companyId, {
          name,
          channel,
          body,
          category,
          purpose,
          subject,
          requiresApproval,
        })
      );
      return res.status(201).json({ template });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/communications/costs', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const summary = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.getCommunicationsCostSummary(tx, auth.companyId)
      );
      return res.json(summary);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Reusable Customer Segments ─────────────────────────────────────
  router.get('/communications/segments', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const segments = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.listSegments(tx, auth.companyId)
      );
      return res.json({ segments });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/segments', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const name = String(req.body?.name || '').trim();
      if (!name) return res.status(400).json({ error: 'Segment name is required' });
      const segment = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.createSegment(
          tx,
          auth.companyId,
          {
            name,
            description: req.body?.description ?? null,
            criteria: req.body?.criteria && typeof req.body.criteria === 'object' ? req.body.criteria : {},
          },
          auth.userId
        )
      );
      return res.status(201).json({ segment });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/communications/segments/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = parsePositiveInt(req.params.id);
      if (!id) return res.status(400).json({ error: 'Valid segment id is required' });
      const deleted = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.deleteSegment(tx, auth.companyId, id)
      );
      if (!deleted) return res.status(404).json({ error: 'Segment not found' });
      return res.json({ deleted: true });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Reminders & Follow-ups (separate from message records) ─────────
  router.get('/communications/reminders', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const reminders = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.listReminders(tx, auth.companyId, {
          status: req.query.status ? String(req.query.status) : undefined,
          category: req.query.category ? String(req.query.category) : undefined,
          customerId: parsePositiveInt(req.query.customerId) ?? undefined,
          assignedToUserId: parsePositiveInt(req.query.assignedToUserId) ?? undefined,
          limit: Number(req.query.limit || 100),
        })
      );
      return res.json({ reminders });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/reminders', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const { title, dueDate } = req.body || {};
      if (!title || !dueDate) {
        return res.status(400).json({ error: 'title and dueDate are required' });
      }
      const reminder = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.createReminder(
          tx,
          auth.companyId,
          {
            customerId: parsePositiveInt(req.body?.customerId),
            relatedEntityType: req.body?.relatedEntityType ?? null,
            relatedEntityId: parsePositiveInt(req.body?.relatedEntityId),
            relatedEntityRef: req.body?.relatedEntityRef ?? null,
            category: req.body?.category || 'follow_up',
            title: String(title),
            description: req.body?.description ?? null,
            dueDate: String(dueDate),
            assignedToUserId: parsePositiveInt(req.body?.assignedToUserId),
            priority: req.body?.priority || 'normal',
            recurrenceRule: req.body?.recurrenceRule ?? null,
            idempotencyKey: req.body?.idempotencyKey ?? null,
          },
          auth.userId
        )
      );
      return res.status(201).json({ reminder });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/communications/reminders/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = parsePositiveInt(req.params.id);
      if (!id) return res.status(400).json({ error: 'Valid reminder id is required' });
      const reminder = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.updateReminder(tx, auth.companyId, id, req.body || {}, auth.userId)
      );
      return res.json({ reminder });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/reminders/auto-generate', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.autoGenerateReminders(tx, auth.companyId, auth.userId)
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/reminders/:id/initiate-communication', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const reminderId = parsePositiveInt(req.params.id);
      if (!reminderId) return res.status(400).json({ error: 'Valid reminder id is required' });
      const { channel, recipient, subject, body, scheduledFor } = req.body || {};
      if (!channel || !recipient || !body) {
        return res.status(400).json({ error: 'channel, recipient and body are required' });
      }
      const out = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
        const list = await commsService.listReminders(tx, auth.companyId, { limit: 200 });
        const rem = list.find(r => r.id === reminderId);
        if (!rem) throw new AccountingError(404, 'Reminder not found', 'REMINDER_NOT_FOUND');
        const message = await commsService.queueMessage(tx, auth.companyId, {
          channel,
          recipient,
          subject: subject || rem.title,
          body: String(body),
          category: 'operational',
          purpose: rem.category || 'follow_up',
          customerId: rem.customerId,
          relatedEntityType: rem.relatedEntityType,
          relatedEntityId: rem.relatedEntityId,
          relatedReminderId: reminderId,
          scheduledFor: scheduledFor ?? null,
          createdBy: auth.userId,
        });
        const updatedReminder = await commsService.updateReminder(
          tx,
          auth.companyId,
          reminderId,
          { communicationMessageId: message.id, status: rem.status === 'pending' ? 'in_progress' : rem.status },
          auth.userId
        );
        return { message, reminder: updatedReminder };
      });
      return res.status(201).json(out);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Unified Activity Log ───────────────────────────────────────────
  router.get('/communications/activity-log', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const sourceRaw = String(req.query.source || 'all');
      const source = ['all', 'communication', 'manual_activity', 'system_event', 'ai_recommendation'].includes(sourceRaw)
        ? (sourceRaw as commsService.ActivitySourceKind | 'all')
        : 'all';
      const rawActivities = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.getActivityLog(tx, auth.companyId, {
          sourceKind: source,
          customerId: parsePositiveInt(req.query.customerId) ?? undefined,
          limit: Number(req.query.limit || 200),
        })
      );
      const searchQ = req.query.search ? String(req.query.search).trim().toLowerCase() : '';
      const dateFromMs = req.query.dateFrom ? new Date(`${String(req.query.dateFrom)}T00:00:00.000Z`).getTime() : null;
      const dateToMs = req.query.dateTo ? new Date(`${String(req.query.dateTo)}T23:59:59.999Z`).getTime() : null;
      const activities = rawActivities.filter(entry => {
        if (searchQ) {
          const hay = `${entry.title || ''} ${entry.description || ''} ${entry.customerName || ''} ${entry.actor || ''} ${entry.activityType || ''}`.toLowerCase();
          if (!hay.includes(searchQ)) return false;
        }
        const ts = new Date(entry.timestamp).getTime();
        if (dateFromMs !== null && !Number.isNaN(dateFromMs) && ts < dateFromMs) return false;
        if (dateToMs !== null && !Number.isNaN(dateToMs) && ts > dateToMs) return false;
        return true;
      });
      return res.json({ activities });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Transaction-Triggered Communication Defaults & Prep ────────────
  router.get('/communications/transaction-settings', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const settings = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.getTransactionCommSettings(tx, auth.companyId)
      );
      const types = Object.entries(commsService.ALLOWED_TRANSACTION_COMM_TYPES).map(([key, spec]) => ({
        key,
        label: spec.label,
        category: spec.category,
        purpose: spec.purpose,
        mode: settings[key] || 'suggest_and_confirm',
      }));
      return res.json({ settings, types, disallowed: Array.from(commsService.DISALLOWED_CUSTOMER_COMM_TYPES) });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.put('/communications/transaction-settings', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const settings = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.saveTransactionCommSettings(tx, auth.companyId, req.body?.settings || req.body || {})
      );
      return res.json({ settings });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/transaction-prepare', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const { transactionType, entityId, customerId, docNumber, amount, dueDate, status } = req.body || {};
      if (!transactionType || !entityId || !customerId || !docNumber) {
        return res.status(400).json({ error: 'transactionType, entityId, customerId and docNumber are required' });
      }
      const prepared = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        commsService.prepareTransactionCommunication(tx, auth.companyId, {
          transactionType: String(transactionType),
          entityId: Number(entityId),
          customerId: Number(customerId),
          docNumber: String(docNumber),
          amount,
          dueDate,
          status,
        })
      );
      return res.json(prepared);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Prime Intelligence Integration (reuses existing AI infra) ──────
  router.post('/communications/ai/draft', requirePermission('ai:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const b = req.body || {};
      const draft = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        aiCommsService.generateMessageDraft(tx, auth.companyId, auth.userId, {
          scenario: b.scenario || 'general_follow_up',
          tone: b.tone || 'professional',
          channel: b.channel || 'email',
          customerId: parsePositiveInt(b.customerId),
          relatedEntityType: b.relatedEntityType ?? null,
          relatedEntityId: parsePositiveInt(b.relatedEntityId),
          customInstructions: b.customInstructions ?? null,
        })
      );
      return res.json(draft);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/ai/suggest-reply', requirePermission('ai:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.body?.messageId);
      if (!messageId) return res.status(400).json({ error: 'Valid messageId is required' });
      const tone = req.body?.tone || 'professional';
      const suggestion = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        aiCommsService.suggestReplyForMessage(tx, auth.companyId, auth.userId, messageId, tone)
      );
      return res.json(suggestion);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/communications/ai/analyze/:id', requirePermission('ai:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const messageId = parsePositiveInt(req.params.id);
      if (!messageId) return res.status(400).json({ error: 'Valid message id is required' });
      const analysis = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        aiCommsService.analyzeConversationMessage(tx, auth.companyId, auth.userId, messageId)
      );
      return res.json(analysis);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/communications/customers/:customerId/ai-insights', requirePermission('ai:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveInt(req.params.customerId);
      if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
      const insights = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        aiCommsService.getCustomerHealthAndRecommendations(tx, auth.companyId, customerId)
      );
      return res.json(insights);
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}