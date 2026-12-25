import { Router, Request, Response } from 'express';
import { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware, setSessionCookie } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { parseCookies, sha256Hex, verifySignedSessionCookieValue } from '../supabaseAuth.ts';
import { hasPermission } from '../permissions.ts';
import * as waService from '../services/whatsappDeliveryService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const msg = (err as any)?.message || 'WhatsApp delivery service error';
  console.error('[WhatsApp Delivery Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
  );
}

const SHARE_VERIFY_COOKIE_PREFIX = 'wa_doc_access_';

async function hasAuthorizedCompanySession(
  req: Request,
  db: ServerDatabase,
  companyId: number,
  documentKind: string
): Promise<boolean> {
  const cookies = parseCookies(req.headers.cookie);
  const signedCookie = cookies[db.config.cookieName];
  const authHeader = req.headers.authorization;
  const bearerToken =
    typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : null;

  const signedCandidate = signedCookie || bearerToken;
  if (!signedCandidate) return false;
  const rawToken = verifySignedSessionCookieValue(signedCandidate, db.config.authSessionSecret);
  if (!rawToken) return false;

  const tokenHash = sha256Hex(rawToken);
  const rowRes = await db.withSystemDb(tx =>
    tx.query<{
      company_id: number;
      company_active: boolean;
      role: string;
      user_active: boolean;
      membership_active: boolean;
      membership_revoked_at: string | null;
      current_user_session_version: number;
      session_user_version: number;
      current_membership_version: number;
      session_membership_version: number;
      revoked_at: string | null;
      expires_at: string;
    }>(
      `SELECT s.active_company_id AS company_id,
              c.is_active AS company_active,
              m.role,
              u.is_active AS user_active,
              m.is_active AS membership_active,
              m.revoked_at::text AS membership_revoked_at,
              u.session_version AS current_user_session_version,
              s.user_session_version AS session_user_version,
              m.membership_version AS current_membership_version,
              s.membership_version AS session_membership_version,
              s.revoked_at::text, s.expires_at::text
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN companies c ON c.id = s.active_company_id
         JOIN company_memberships m ON m.id = s.membership_id AND m.company_id = s.active_company_id
        WHERE s.session_token_hash = $1 LIMIT 1`,
      [tokenHash]
    )
  );
  if (rowRes.rows.length === 0) return false;
  const sess = rowRes.rows[0];
  if (
    !sess.user_active ||
    !sess.company_active ||
    !sess.membership_active ||
    sess.membership_revoked_at ||
    sess.revoked_at ||
    Number(sess.current_user_session_version) !== Number(sess.session_user_version) ||
    Number(sess.current_membership_version) !== Number(sess.session_membership_version) ||
    new Date(sess.expires_at).getTime() <= Date.now()
  ) {
    return false;
  }
  if (Number(sess.company_id) !== companyId) return false;
  const reqPerm = waService.requiredPermissionForDocumentKind(documentKind);
  return hasPermission(sess.role as any, reqPerm);
}

function renderProtectedHtmlDocument(snap: waService.ShareSnapshot, expiresAt: string): string {
  const rawCur = String(snap.company.currency || snap.currencyCode || 'K').trim();
  const cur = rawCur.toUpperCase() === 'MWK' ? 'K' : rawCur;
  const fmtAmt = (n: number) => `${cur} ${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const rowsHtml = snap.lines
    .map(
      l => `<tr>
        <td>${esc(l.description)}</td>
        <td class="num">${esc(l.quantity)}</td>
        <td class="num">${esc(fmtAmt(l.rate))}</td>
        <td class="num">${esc(fmtAmt(l.amount))}</td>
      </tr>`
    )
    .join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(snap.title)} — ${esc(snap.documentNumber)}</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:24px}
  .sheet{max-width:760px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px;box-shadow:0 8px 24px rgba(15,23,42,.06)}
  .head{display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #0f172a;padding-bottom:14px;margin-bottom:18px}
  h1{margin:0;font-size:18px} .muted{color:#64748b;font-size:12px}
  .doc-title{font-size:18px;font-weight:800;color:#0f766e;text-align:right}
  table{width:100%;border-collapse:collapse;margin-top:14px;font-size:13px}
  th,td{padding:8px;border-bottom:1px solid #e2e8f0;text-align:left}
  th{background:#f1f5f9;font-size:11px;text-transform:uppercase;color:#475569}
  .num{text-align:right;font-family:ui-monospace,monospace}
  .totals{margin-top:16px;margin-left:auto;max-width:280px;font-size:13px}
  .totals div{display:flex;justify-content:space-between;padding:4px 0}
  .grand{border-top:2px solid #0f172a;font-weight:800;font-size:15px;padding-top:6px;margin-top:4px}
  .foot{margin-top:20px;font-size:11px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:10px}
</style></head><body>
<div class="sheet">
  <div class="head">
    <div>
      <h1>${esc(snap.company.name)}</h1>
      <div class="muted">${esc([snap.company.address, snap.company.cityStateZip].filter(Boolean).join(' · '))}</div>
      <div class="muted">${esc([snap.company.phone, snap.company.email].filter(Boolean).join(' · '))}</div>
    </div>
    <div>
      <div class="doc-title">${esc(snap.title)}</div>
      <div class="num" style="font-weight:700">${esc(snap.documentNumber)}</div>
      <div class="muted" style="text-align:right">Date: ${esc(snap.documentDate)}${snap.dueDate ? ` · Due: ${esc(snap.dueDate)}` : ''}</div>
      <div class="muted" style="text-align:right;text-transform:uppercase">Status: ${esc(snap.status)}</div>
    </div>
  </div>
  <div><span class="muted">RECIPIENT:</span> <strong>${esc(snap.counterpartyName)}</strong></div>
  ${snap.lines.length > 0 ? `<table><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead><tbody>${rowsHtml}</tbody></table>` : ''}
  <div class="totals">
    <div><span>Subtotal</span><span class="num">${esc(fmtAmt(snap.totals.subtotal))}</span></div>
    <div><span>Tax</span><span class="num">${esc(fmtAmt(snap.totals.taxAmount))}</span></div>
    <div class="grand"><span>Total</span><span class="num">${esc(fmtAmt(snap.totals.total))}</span></div>
    ${snap.totals.balanceDue !== undefined ? `<div><span>Balance Due</span><span class="num">${esc(fmtAmt(snap.totals.balanceDue))}</span></div>` : ''}
  </div>
  ${snap.notes ? `<div class="foot"><strong>Notes:</strong> ${esc(snap.notes)}</div>` : ''}
  <div class="foot">Protected document link · Access expires ${esc(new Date(expiresAt).toUTCString())}.</div>
</div></body></html>`;
}

function renderGateHtml(options: {
  companyName: string;
  documentKind: string;
  documentNumber: string;
  token: string;
  mode: 'verify' | 'login_required' | 'unavailable';
  message?: string;
}): string {
  const title =
    options.mode === 'unavailable'
      ? 'Document Link Unavailable'
      : options.mode === 'login_required'
        ? 'Sign-In Required'
        : 'Verify Access to View Document';
  const formHtml =
    options.mode === 'verify'
      ? `<form method="POST" action="/api/whatsapp/shared/${encodeURIComponent(options.token)}/verify">
          <label for="code">Enter the 6-digit access code or the last 4 digits of your WhatsApp phone number</label>
          <input id="code" name="code" type="text" autocomplete="one-time-code" required placeholder="e.g. 123456 or 4567" />
          <button type="submit">View Protected Document</button>
        </form>`
      : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — ${esc(options.companyName)}</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:32px 16px}
  .card{max-width:440px;margin:24px auto;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;box-shadow:0 8px 24px rgba(15,23,42,.06)}
  h1{margin:0 0 6px 0;font-size:18px} .sub{color:#475569;font-size:13px;margin-bottom:16px}
  label{display:block;font-size:12px;font-weight:600;color:#334155;margin-bottom:6px}
  input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:15px;margin-bottom:12px}
  button{width:100%;padding:10px 14px;background:#0f766e;color:#fff;border:0;border-radius:8px;font-weight:600;font-size:14px;cursor:pointer}
  .err{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;border-radius:8px;padding:10px 12px;font-size:12px;margin-bottom:12px}
</style></head><body>
<div class="card">
  <h1>${esc(options.companyName)}</h1>
  <div class="sub">${esc(options.documentKind.replace(/_/g, ' '))} · ${esc(options.documentNumber)}</div>
  ${options.message ? `<div class="err">${esc(options.message)}</div>` : ''}
  ${formHtml}
  ${options.mode === 'login_required' ? '<p class="sub">This document link requires an authorized signed-in company session.</p>' : ''}
</div></body></html>`;
}

export function createWhatsAppDeliveryRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  // ── Protected document share endpoints (access-policy gated, never open public data) ──

  router.get('/whatsapp/shared/:token', async (req: Request, res: Response) => {
    try {
      const token = String(req.params.token || '');
      const lookup = await db.withSystemDb(tx => waService.lookupShareLinkByToken(tx, token));
      const wantsJson = req.query.format === 'json' || req.accepts(['html', 'json']) === 'json';

      if (lookup.status === 'not_found') {
        if (wantsJson) return res.status(404).json({ error: 'Document link not found' });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(404).send(
          renderGateHtml({
            companyName: 'Prime Printing',
            documentKind: 'document',
            documentNumber: 'Not recognised',
            token,
            mode: 'unavailable',
            message: 'This document link is invalid or no longer exists.',
          })
        );
      }

      const { link } = lookup;
      if (lookup.status !== 'active') {
        const msg =
          lookup.status === 'revoked'
            ? 'This document link has been revoked by the sender.'
            : lookup.status === 'expired'
              ? 'This document link has expired.'
              : 'This document link has reached its maximum view limit.';
        if (wantsJson) return res.status(410).json({ error: msg, code: lookup.status.toUpperCase() });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(410).send(
          renderGateHtml({
            companyName: link.companyName,
            documentKind: link.documentKind,
            documentNumber: link.documentNumber,
            token,
            mode: 'unavailable',
            message: msg,
          })
        );
      }

      const sessionAuthorized = await hasAuthorizedCompanySession(
        req,
        db,
        link.companyId,
        link.documentKind
      );

      if (!sessionAuthorized) {
        if (link.accessPolicy === 'authenticated_only') {
          if (wantsJson) {
            return res.status(401).json({
              error: 'Authentication required to view this document',
              code: 'AUTH_REQUIRED',
              accessPolicy: link.accessPolicy,
            });
          }
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          return res.status(401).send(
            renderGateHtml({
              companyName: link.companyName,
              documentKind: link.documentKind,
              documentNumber: link.documentNumber,
              token,
              mode: 'login_required',
              message: 'Please sign in with an authorized company account to view this document.',
            })
          );
        }

        const cookies = parseCookies(req.headers.cookie);
        const cookieOk = waService.verifyShareVerificationCookie(
          cookies[`${SHARE_VERIFY_COOKIE_PREFIX}${link.id}`],
          link.id
        );
        const headerCode = req.get('x-share-access-code') || '';
        const headerOk = headerCode ? waService.verifyShareLinkPasscode(link, headerCode) : false;

        if (!cookieOk && !headerOk) {
          if (wantsJson) {
            return res.status(403).json({
              error: 'Recipient verification required before viewing this document',
              code: 'VERIFICATION_REQUIRED',
              accessPolicy: link.accessPolicy,
              documentKind: link.documentKind,
              documentNumber: link.documentNumber,
              companyName: link.companyName,
            });
          }
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          return res.status(403).send(
            renderGateHtml({
              companyName: link.companyName,
              documentKind: link.documentKind,
              documentNumber: link.documentNumber,
              token,
              mode: 'verify',
            })
          );
        }
      }

      await db.withCompanyDb(link.companyId, tx =>
        waService.recordShareLinkAccess(
          tx,
          link,
          sessionAuthorized ? 'authenticated_session' : 'recipient_verified'
        )
      );

      if (!link.snapshot) {
        return res.status(404).json({ error: 'Document snapshot unavailable' });
      }

      if (wantsJson) {
        return res.json({
          documentKind: link.documentKind,
          documentNumber: link.documentNumber,
          expiresAt: link.expiresAt,
          snapshot: link.snapshot,
        });
      }

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(renderProtectedHtmlDocument(link.snapshot, link.expiresAt));
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/whatsapp/shared/:token/verify', async (req: Request, res: Response) => {
    try {
      const token = String(req.params.token || '');
      const candidate = String(req.body?.code || req.body?.last4 || '');
      const wantsJson = req.query.format === 'json' || req.accepts(['html', 'json']) === 'json';

      const lookup = await db.withSystemDb(tx => waService.lookupShareLinkByToken(tx, token));
      if (lookup.status !== 'active') {
        if (wantsJson) return res.status(410).json({ error: 'Share link unavailable or expired' });
        return res.status(410).send(
          renderGateHtml({
            companyName: lookup.status === 'not_found' ? 'Prime Printing' : lookup.link.companyName,
            documentKind: lookup.status === 'not_found' ? 'document' : lookup.link.documentKind,
            documentNumber: lookup.status === 'not_found' ? 'Unavailable' : lookup.link.documentNumber,
            token,
            mode: 'unavailable',
            message: 'This document link is unavailable or expired.',
          })
        );
      }

      const { link } = lookup;
      if (!waService.verifyShareLinkPasscode(link, candidate)) {
        if (wantsJson) return res.status(403).json({ error: 'Invalid verification code or phone digits' });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(403).send(
          renderGateHtml({
            companyName: link.companyName,
            documentKind: link.documentKind,
            documentNumber: link.documentNumber,
            token,
            mode: 'verify',
            message: 'The code or last 4 digits did not match the intended recipient.',
          })
        );
      }

      const cookieVal = waService.signShareVerificationCookie(link.id, Date.now() + 15 * 60_000);
      setSessionCookie(
        req,
        res,
        `${SHARE_VERIFY_COOKIE_PREFIX}${link.id}`,
        cookieVal,
        15 * 60,
        db.config.isProduction
      );

      if (wantsJson) {
        return res.json({ verified: true, expiresAt: link.expiresAt, snapshot: link.snapshot });
      }
      return res.redirect(303, `/api/whatsapp/shared/${encodeURIComponent(token)}`);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ── Authenticated company WhatsApp delivery routes ──

  router.use('/whatsapp', requireAuth, csrfProtection, rejectCrossCompanyParams, requireEntitlement('communications.messaging'));

  router.get('/whatsapp/deliveries', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const deliveries = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        waService.listWhatsAppDeliveries(tx, auth.companyId, {
          documentKind: req.query.documentKind ? String(req.query.documentKind) : undefined,
          documentId: req.query.documentId ? Number(req.query.documentId) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        })
      );
      return res.json({ deliveries });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/whatsapp/deliveries/prepare', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const b = req.body || {};
      const baseUrl = `${req.protocol}://${req.get('host') || ''}`.replace(/\/+$/, '');
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        waService.prepareWhatsAppDelivery(tx, auth.companyId, toActor(req), {
          clientRequestId: String(b.clientRequestId || ''),
          sourceModule: String(b.sourceModule || 'send_modal'),
          documentKind: b.documentKind ?? null,
          documentId: b.documentId != null ? Number(b.documentId) : null,
          documentNumber: b.documentNumber ?? null,
          customerId: b.customerId != null ? Number(b.customerId) : null,
          vendorId: b.vendorId != null ? Number(b.vendorId) : null,
          recipientName: b.recipientName ?? null,
          recipientPhone: b.recipientPhone ?? null,
          deliveryMode: b.deliveryMode || 'message_only',
          messageLength: Number(b.messageLength || 0),
          createShareLink: Boolean(b.createShareLink),
          accessPolicy: b.accessPolicy,
          expiresInHours: b.expiresInHours != null ? Number(b.expiresInHours) : undefined,
          periodStart: b.periodStart ?? null,
          periodEnd: b.periodEnd ?? null,
          syncCommunicationsInbox: Boolean(b.syncCommunicationsInbox),
          messageBodyForInbox: b.messageBodyForInbox ?? null,
          baseUrl,
          attachmentsDir: db.config.attachmentsDir,
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/whatsapp/deliveries/:id/state', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const deliveryId = Number(req.params.id);
      if (!Number.isInteger(deliveryId) || deliveryId <= 0) {
        return res.status(400).json({ error: 'Invalid delivery id' });
      }
      const nextState = String(req.body?.state || '').trim() as any;
      if (!['prepared', 'whatsapp_opened', 'user_confirmed_sent', 'failed', 'cancelled'].includes(nextState)) {
        return res.status(400).json({ error: 'Invalid WhatsApp delivery state' });
      }
      const delivery = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        waService.updateWhatsAppDeliveryState(tx, auth.companyId, toActor(req), deliveryId, {
          state: nextState,
          failureReason: req.body?.failureReason ?? null,
          communicationMessageId: req.body?.communicationMessageId != null ? Number(req.body.communicationMessageId) : null,
        })
      );
      return res.json({ delivery });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/whatsapp/links/:id/revoke', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const linkId = Number(req.params.id);
      if (!Number.isInteger(linkId) || linkId <= 0) {
        return res.status(400).json({ error: 'Invalid share link id' });
      }
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        waService.revokeShareLink(tx, auth.companyId, toActor(req), linkId)
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}
