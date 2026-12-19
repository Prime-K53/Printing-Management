import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { resolveAuthSessionSecret } from '../config.ts';

const CSRF_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

function hmacFor(sessionId: string, issuedAtHex: string, nonceHex: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${sessionId}.${issuedAtHex}.${nonceHex}`)
    .digest('hex');
}

/**
 * Issues a stateless, session-bound CSRF token (`<tsHex>.<nonceHex>.<hmacHex>`).
 * Because verification relies only on HMAC + sessionId, tokens remain valid
 * across horizontally scaled web instances without requiring Redis or sticky sessions.
 */
export function generateCsrfToken(sessionId: string, secret = resolveAuthSessionSecret()): string {
  const issuedAtHex = Date.now().toString(16);
  const nonceHex = crypto.randomBytes(16).toString('hex');
  const sig = hmacFor(sessionId, issuedAtHex, nonceHex, secret);
  return `${issuedAtHex}.${nonceHex}.${sig}`;
}

export function validateCsrfToken(
  sessionId: string,
  token: string,
  secret = resolveAuthSessionSecret()
): boolean {
  if (!sessionId || !token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [issuedAtHex, nonceHex, providedSig] = parts;
  if (!issuedAtHex || !nonceHex || !providedSig) return false;

  const issuedAt = Number.parseInt(issuedAtHex, 16);
  if (!Number.isFinite(issuedAt) || issuedAt <= 0) return false;
  const now = Date.now();
  if (issuedAt > now + 60_000 || now - issuedAt > CSRF_TTL_MS) {
    return false;
  }

  const expectedSig = hmacFor(sessionId, issuedAtHex, nonceHex, secret);
  try {
    const a = Buffer.from(expectedSig, 'hex');
    const b = Buffer.from(providedSig, 'hex');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Whether CSRF tokens are enforced for cookie-authenticated mutations.
 *
 * - `PMS_CSRF=off`      → never enforce (emergency escape hatch)
 * - `PMS_CSRF=enforce`  → always enforce (used by the CSRF regression test)
 * - otherwise           → enforce in production only
 */
export function csrfEnforced(): boolean {
  const mode = (process.env.PMS_CSRF || '').trim().toLowerCase();
  if (mode === 'off' || mode === '0' || mode === 'false') return false;
  if (mode === 'enforce' || mode === 'on' || mode === '1' || mode === 'true') return true;
  return process.env.NODE_ENV === 'production';
}

export function csrfProtection(req: Request, res: Response, next: NextFunction) {
  // Skip for GET, HEAD, OPTIONS (safe methods)
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  // Skip for bearer token auth (in-memory Bearer / Supabase JWT)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return next();
  }

  // Skip for webhook endpoints
  if (req.path.includes('/webhooks/') || req.path.includes('/verify/')) {
    return next();
  }

  if (!csrfEnforced()) {
    return next();
  }

  const sessionId = String(
    (req as any).auth?.sessionId ?? (req.headers['x-session-id'] as string) ?? ''
  );
  const csrfToken = (req.headers['x-csrf-token'] as string) || req.body?._csrf;

  if (!sessionId || !csrfToken) {
    return res.status(403).json({ error: 'CSRF token missing' });
  }

  if (!validateCsrfToken(sessionId, csrfToken)) {
    return res.status(403).json({ error: 'Invalid CSRF token' });
  }

  next();
}