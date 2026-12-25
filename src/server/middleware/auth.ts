import { NextFunction, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { CompanyRole, hasPermission, Permission } from '../permissions.ts';
import {
  parseCookies,
  sha256Hex,
  verifySignedSessionCookieValue,
  verifySupabaseJwt,
} from '../supabaseAuth.ts';
import { writeAuditLog } from '../audit.ts';
import { logger } from '../logger.ts';
import { isAllowedInReadOnlyMode, resolveCompanyEntitlements } from '../services/entitlements.ts';

export interface AuthContext {
  sessionId: number | null;
  authMode: 'session_cookie' | 'supabase_jwt';
  userId: number;
  username: string;
  email: string;
  displayName: string;
  mustChangePassword: boolean;
  companyId: number;
  companySlug: string;
  companyName: string;
  membershipId: number;
  role: CompanyRole;
  userSessionVersion: number;
  membershipVersion: number;
  allowedBranchIds: number[] | null;
}

function normalizeAllowedBranchIds(raw: unknown): number[] | null {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) {
    return raw
      .map(v => Number(v))
      .filter(n => Number.isInteger(n) && n > 0);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed === '{}') return [];
    const inner = trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed.slice(1, -1) : trimmed;
    if (!inner.trim()) return [];
    return inner
      .split(',')
      .map(v => Number(v.trim()))
      .filter(n => Number.isInteger(n) && n > 0);
  }
  return null;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function getClientIp(req: Request): string {
  // Only trust X-Forwarded-For when explicitly behind a proxy (TRUST_PROXY).
  // Otherwise a client could spoof its IP to evade per-IP rate limiting.
  if (process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1') {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.length > 0) {
      return fwd.split(',')[0].trim();
    }
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

export function isHttpsRequest(req?: Request): boolean {
  if (!req) return process.env.NODE_ENV === 'production';
  const proto = String(req.headers?.['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto.includes('https'));
}

export function setSessionCookie(
  req: Request,
  res: Response,
  cookieName: string,
  value: string,
  maxAgeSec: number,
  isProduction: boolean
) {
  const https = isHttpsRequest(req) || isProduction;
  res.cookie(cookieName, value, {
    httpOnly: true,
    sameSite: https ? 'none' : 'lax',
    secure: https,
    ...(https ? { partitioned: true } : {}),
    maxAge: maxAgeSec * 1000,
    path: '/',
  } as any);
}

export function clearSessionCookie(res: Response, cookieName: string, req?: Request) {
  const https = isHttpsRequest(req) || process.env.NODE_ENV === 'production';
  res.clearCookie(cookieName, {
    httpOnly: true,
    sameSite: https ? 'none' : 'lax',
    secure: https,
    ...(https ? { partitioned: true } : {}),
    path: '/',
  } as any);
}

function isPastDate(dateStr: string | null): boolean {
  if (!dateStr) return false;
  const today = new Date().toISOString().slice(0, 10);
  return dateStr.slice(0, 10) < today;
}

interface SessionLookupRow {
  session_id: number;
  user_id: number;
  username: string;
  email: string;
  display_name: string;
  user_active: boolean;
  user_expires_on: string | null;
  current_user_session_version: number;
  session_recorded_user_version: number;
  must_change_password: boolean;
  company_id: number;
  company_slug: string;
  company_name: string;
  company_active: boolean;
  membership_id: number;
  role: CompanyRole;
  membership_active: boolean;
  membership_expires_on: string | null;
  membership_revoked_at: string | null;
  current_membership_version: number;
  session_recorded_membership_version: number;
  allowed_branch_ids: unknown;
  session_expires_at: string;
  last_seen_at: string;
  session_revoked_at: string | null;
}

function parseRequestedCompanyHeader(
  rawHeader: string | string[] | undefined
): { provided: false } | { provided: true; valid: true; companyId: number; raw: string } | { provided: true; valid: false; raw: string } {
  if (rawHeader === undefined || rawHeader === null) return { provided: false };
  const raw = Array.isArray(rawHeader) ? String(rawHeader[0] ?? '') : String(rawHeader);
  const trimmed = raw.trim();
  if (!trimmed) return { provided: false };
  if (!/^\d+$/.test(trimmed)) return { provided: true, valid: false, raw: trimmed };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return { provided: true, valid: false, raw: trimmed };
  }
  return { provided: true, valid: true, companyId: parsed, raw: trimmed };
}

export function createAuthMiddleware(db: ServerDatabase) {
  const validateServerSession = async (rawToken: string, req: Request) => {
    const tokenHash = sha256Hex(rawToken);
    const requestedHeader = parseRequestedCompanyHeader(req.headers['x-company-id']);

    return db.withSystemDb(async tx => {
      const r = await tx.query<SessionLookupRow>(
        `SELECT
           s.id AS session_id,
           u.id AS user_id,
           u.username,
           u.email,
           u.display_name,
           u.is_active AS user_active,
           u.expires_on::text AS user_expires_on,
           u.session_version AS current_user_session_version,
           s.user_session_version AS session_recorded_user_version,
           u.must_change_password,
           c.id AS company_id,
           c.slug AS company_slug,
           c.name AS company_name,
           c.is_active AS company_active,
           m.id AS membership_id,
           m.role,
           m.is_active AS membership_active,
           m.expires_on::text AS membership_expires_on,
           m.revoked_at::text AS membership_revoked_at,
           m.membership_version AS current_membership_version,
           s.membership_version AS session_recorded_membership_version,
           m.allowed_branch_ids,
           s.expires_at::text AS session_expires_at,
           s.last_seen_at::text AS last_seen_at,
           s.revoked_at::text AS session_revoked_at
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN companies c ON c.id = s.active_company_id
         JOIN company_memberships m ON m.id = s.membership_id AND m.company_id = s.active_company_id
         WHERE s.session_token_hash = $1
         LIMIT 1`,
        [tokenHash]
      );

      if (r.rows.length === 0) {
        return { ok: false as const, status: 401, clearCookie: true, error: 'Session not found' };
      }
      const row = r.rows[0];
      const nowMs = Date.now();

      if (row.session_revoked_at) {
        return { ok: false as const, status: 401, clearCookie: true, error: 'Session has been revoked' };
      }
      if (new Date(row.session_expires_at).getTime() <= nowMs) {
        await tx.query(
          `UPDATE auth_sessions SET revoked_at = NOW(), revoke_reason = 'expired' WHERE id = $1`,
          [row.session_id]
        );
        return { ok: false as const, status: 401, clearCookie: true, error: 'Session expired' };
      }
      const idleMs = nowMs - new Date(row.last_seen_at).getTime();
      if (idleMs > db.config.idleTimeoutSeconds * 1000) {
        await tx.query(
          `UPDATE auth_sessions SET revoked_at = NOW(), revoke_reason = 'idle_timeout' WHERE id = $1`,
          [row.session_id]
        );
        return {
          ok: false as const,
          status: 401,
          clearCookie: true,
          error: 'Session timed out due to inactivity',
        };
      }
      if (!row.user_active || isPastDate(row.user_expires_on)) {
        return {
          ok: false as const,
          status: 403,
          clearCookie: true,
          error: 'User account is deactivated or expired',
        };
      }
      if (Number(row.current_user_session_version) !== Number(row.session_recorded_user_version)) {
        return {
          ok: false as const,
          status: 401,
          clearCookie: true,
          error: 'Session invalidated by account security change',
        };
      }

      // Per-tab tenant scoping: if X-Company-Id is supplied, resolve and verify
      // live membership for that specific company WITHOUT mutating other tabs'
      // auth_sessions.active_company_id. Unauthorized headers are rejected with
      // 403 and logged under the caller's session company.
      let resolvedCompanyId = Number(row.company_id);
      let resolvedCompanySlug = row.company_slug;
      let resolvedCompanyName = row.company_name;
      let resolvedMembershipId = Number(row.membership_id);
      let resolvedRole = row.role;
      let resolvedMembershipVersion = Number(row.current_membership_version);
      let resolvedAllowedBranchIds = normalizeAllowedBranchIds(row.allowed_branch_ids);

      if (requestedHeader.provided) {
        if (!requestedHeader.valid) {
          await writeAuditLog(tx, {
            companyId: Number(row.company_id),
            actorUserId: Number(row.user_id),
            actorUsername: row.username,
            action: 'CROSS_COMPANY_ATTEMPT',
            tableName: 'security_guard',
            recordId: 0,
            newValues: {
              source: 'header.x-company-id',
              attemptedCompanyId: requestedHeader.raw,
              authorizedCompanyId: Number(row.company_id),
              path: req.originalUrl,
              method: req.method,
            },
          });
          return {
            ok: false as const,
            status: 403,
            clearCookie: false,
            error: 'Cross-company access denied. Invalid tenant header.',
          };
        }

        if (requestedHeader.companyId !== Number(row.company_id)) {
          const tabMemRes = await tx.query<{
            membership_id: number;
            company_id: number;
            company_slug: string;
            company_name: string;
            company_active: boolean;
            role: CompanyRole;
            is_active: boolean;
            expires_on: string | null;
            revoked_at: string | null;
            membership_version: number;
            allowed_branch_ids: unknown;
          }>(
            `SELECT
               m.id AS membership_id,
               c.id AS company_id,
               c.slug AS company_slug,
               c.name AS company_name,
               c.is_active AS company_active,
               m.role,
               m.is_active,
               m.expires_on::text AS expires_on,
               m.revoked_at::text AS revoked_at,
               m.membership_version,
               m.allowed_branch_ids
             FROM company_memberships m
             JOIN companies c ON c.id = m.company_id
             WHERE m.user_id = $1 AND m.company_id = $2
             LIMIT 1`,
            [row.user_id, requestedHeader.companyId]
          );

          const tm = tabMemRes.rows[0];
          const tabMemValid =
            Boolean(tm) &&
            Boolean(tm.company_active) &&
            Boolean(tm.is_active) &&
            !tm.revoked_at &&
            !isPastDate(tm.expires_on);

          if (!tabMemValid) {
            await writeAuditLog(tx, {
              companyId: Number(row.company_id),
              actorUserId: Number(row.user_id),
              actorUsername: row.username,
              action: 'CROSS_COMPANY_ATTEMPT',
              tableName: 'security_guard',
              recordId: requestedHeader.companyId,
              newValues: {
                source: 'header.x-company-id',
                attemptedCompanyId: requestedHeader.raw,
                authorizedCompanyId: Number(row.company_id),
                path: req.originalUrl,
                method: req.method,
              },
            });
            return {
              ok: false as const,
              status: 403,
              clearCookie: false,
              error: 'Cross-company access denied. Use authenticated company switching to change tenant context.',
            };
          }

          resolvedCompanyId = Number(tm.company_id);
          resolvedCompanySlug = tm.company_slug;
          resolvedCompanyName = tm.company_name;
          resolvedMembershipId = Number(tm.membership_id);
          resolvedRole = tm.role;
          resolvedMembershipVersion = Number(tm.membership_version);
          resolvedAllowedBranchIds = normalizeAllowedBranchIds(tm.allowed_branch_ids);
        } else {
          if (!row.company_active) {
            return { ok: false as const, status: 403, clearCookie: false, error: 'Active company is disabled' };
          }
          if (
            !row.membership_active ||
            row.membership_revoked_at ||
            isPastDate(row.membership_expires_on)
          ) {
            return {
              ok: false as const,
              status: 403,
              clearCookie: false,
              error: 'Company membership revoked or inactive',
            };
          }
          if (Number(row.current_membership_version) !== Number(row.session_recorded_membership_version)) {
            return {
              ok: false as const,
              status: 401,
              clearCookie: true,
              error: 'Session invalidated by company membership role/status change',
            };
          }
        }
      } else {
        if (!row.company_active) {
          return { ok: false as const, status: 403, clearCookie: false, error: 'Active company is disabled' };
        }
        if (
          !row.membership_active ||
          row.membership_revoked_at ||
          isPastDate(row.membership_expires_on)
        ) {
          return {
            ok: false as const,
            status: 403,
            clearCookie: false,
            error: 'Company membership revoked or inactive',
          };
        }
        if (Number(row.current_membership_version) !== Number(row.session_recorded_membership_version)) {
          return {
            ok: false as const,
            status: 401,
            clearCookie: true,
            error: 'Session invalidated by company membership role/status change',
          };
        }
      }

      await tx.query(`UPDATE auth_sessions SET last_seen_at = NOW() WHERE id = $1`, [row.session_id]);

      return {
        ok: true as const,
        auth: {
          sessionId: Number(row.session_id),
          authMode: 'session_cookie' as const,
          userId: Number(row.user_id),
          username: row.username,
          email: row.email,
          displayName: row.display_name,
          mustChangePassword: Boolean(row.must_change_password),
          companyId: resolvedCompanyId,
          companySlug: resolvedCompanySlug,
          companyName: resolvedCompanyName,
          membershipId: resolvedMembershipId,
          role: resolvedRole,
          userSessionVersion: Number(row.current_user_session_version),
          membershipVersion: resolvedMembershipVersion,
          allowedBranchIds: resolvedAllowedBranchIds,
        },
      };
    });
  };

  const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawCookie = cookies[db.config.cookieName];
      const authHeader = req.headers.authorization;
      const bearerToken =
        typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
          ? authHeader.slice(7).trim()
          : null;

      const enforceReadOnlyIfNeeded = async (authCtx: AuthContext): Promise<boolean> => {
        if (isAllowedInReadOnlyMode(req.method, req.originalUrl || req.path || '')) {
          return true;
        }
        const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, authCtx.companyId));
        if (ent.isTestDemo || ent.isWritable) {
          return true;
        }
        res.status(403).json({
          error:
            ent.status === 'missing'
              ? 'This production company has no active subscription or trial. Write operations are disabled.'
              : `Subscription is ${ent.status} (read-only mode). View, export, and subscription renewal remain available.`,
          code: 'SUBSCRIPTION_READ_ONLY',
          subscriptionStatus: ent.status,
        });
        return false;
      };

      // Path 1: Cookie-backed server-tracked session
      if (rawCookie) {
        const rawToken = verifySignedSessionCookieValue(rawCookie, db.config.authSessionSecret);
        if (!rawToken) {
          clearSessionCookie(res, db.config.cookieName, req);
          return res.status(401).json({ error: 'Invalid session signature' });
        }

        const validation = await validateServerSession(rawToken, req);
        if (!validation.ok) {
          if (validation.clearCookie) {
            clearSessionCookie(res, db.config.cookieName, req);
          }
          return res.status(validation.status).json({ error: validation.error });
        }

        req.auth = validation.auth;
        if (!(await enforceReadOnlyIfNeeded(validation.auth))) return;
        return next();
      }

      // Path 2: Signed server session token passed as Authorization: Bearer (iframe fallback when 3P cookies are blocked)
      if (bearerToken) {
        const rawServerToken = verifySignedSessionCookieValue(bearerToken, db.config.authSessionSecret);
        if (rawServerToken) {
          const validation = await validateServerSession(rawServerToken, req);
          if (!validation.ok) {
            return res.status(validation.status).json({ error: validation.error });
          }
          req.auth = validation.auth;
          if (!(await enforceReadOnlyIfNeeded(validation.auth))) return;
          return next();
        }
      }

      // Path 3: Supabase Bearer JWT verified via remote ES256 JWKS
      if (bearerToken) {
        let claims;
        try {
          claims = await verifySupabaseJwt(bearerToken, db.config);
        } catch {
          return res.status(401).json({ error: 'Invalid or expired Supabase bearer token' });
        }

        const requestedHeader = parseRequestedCompanyHeader(req.headers['x-company-id']);

        const jwtLookup = await db.withSystemDb(async tx => {
          const userRes = await tx.query<{
            id: number;
            username: string;
            email: string;
            display_name: string;
            is_active: boolean;
            expires_on: string | null;
            session_version: number;
            must_change_password: boolean;
          }>(
            `SELECT id, username, email, display_name, is_active, expires_on::text, session_version, must_change_password
               FROM users
              WHERE supabase_uid = $1::uuid
                 OR ($2::text IS NOT NULL AND LOWER(email) = LOWER($2::text))
              LIMIT 1`,
            [claims.sub, claims.email ?? null]
          );

          if (userRes.rows.length === 0) {
            return { ok: false as const, status: 403, error: 'Supabase user has no provisioned local profile' };
          }
          const u = userRes.rows[0];
          if (!u.is_active || isPastDate(u.expires_on)) {
            return { ok: false as const, status: 403, error: 'User account is deactivated or expired' };
          }

          if (requestedHeader.provided && !requestedHeader.valid) {
            return { ok: false as const, status: 403, error: 'Cross-company access denied. Invalid tenant header.' };
          }

          const requestedCompanyId = requestedHeader.provided && requestedHeader.valid ? requestedHeader.companyId : null;

          const memRes = await tx.query<{
            membership_id: number;
            company_id: number;
            company_slug: string;
            company_name: string;
            role: CompanyRole;
            is_default: boolean;
            is_active: boolean;
            expires_on: string | null;
            revoked_at: string | null;
            membership_version: number;
            allowed_branch_ids: unknown;
          }>(
            `SELECT
               m.id AS membership_id,
               m.company_id,
               c.slug AS company_slug,
               c.name AS company_name,
               m.role,
               m.is_default,
               m.is_active,
               m.expires_on::text,
               m.revoked_at::text,
               m.membership_version,
               m.allowed_branch_ids
             FROM company_memberships m
             JOIN companies c ON c.id = m.company_id
             WHERE m.user_id = $1
               AND c.is_active = TRUE
               ${requestedCompanyId ? 'AND m.company_id = $2' : ''}
             ORDER BY m.is_default DESC, m.id ASC
             LIMIT 1`,
            requestedCompanyId ? [u.id, requestedCompanyId] : [u.id]
          );

          if (memRes.rows.length === 0) {
            if (requestedCompanyId) {
              const fallbackRes = await tx.query<{ company_id: number }>(
                `SELECT m.company_id FROM company_memberships m JOIN companies c ON c.id = m.company_id
                  WHERE m.user_id = $1 AND c.is_active = TRUE AND m.is_active = TRUE AND m.revoked_at IS NULL
                  ORDER BY m.is_default DESC, m.id ASC LIMIT 1`,
                [u.id]
              );
              if (fallbackRes.rows.length > 0) {
                await writeAuditLog(tx, {
                  companyId: Number(fallbackRes.rows[0].company_id),
                  actorUserId: Number(u.id),
                  actorUsername: u.username,
                  action: 'CROSS_COMPANY_ATTEMPT',
                  tableName: 'security_guard',
                  recordId: requestedCompanyId,
                  newValues: {
                    source: 'header.x-company-id',
                    attemptedCompanyId: String(requestedCompanyId),
                    authorizedCompanyId: Number(fallbackRes.rows[0].company_id),
                    path: req.originalUrl,
                    method: req.method,
                  },
                });
              }
            }
            return { ok: false as const, status: 403, error: 'No active company membership authorized' };
          }
          const m = memRes.rows[0];
          if (!m.is_active || m.revoked_at || isPastDate(m.expires_on)) {
            return { ok: false as const, status: 403, error: 'Company membership revoked or inactive' };
          }

          return {
            ok: true as const,
            auth: {
              sessionId: null,
              authMode: 'supabase_jwt' as const,
              userId: Number(u.id),
              username: u.username,
              email: u.email,
              displayName: u.display_name,
              mustChangePassword: Boolean(u.must_change_password),
              companyId: Number(m.company_id),
              companySlug: m.company_slug,
              companyName: m.company_name,
              membershipId: Number(m.membership_id),
              role: m.role,
              userSessionVersion: Number(u.session_version),
              membershipVersion: Number(m.membership_version),
              allowedBranchIds: normalizeAllowedBranchIds(m.allowed_branch_ids),
            },
          };
        });

        if (!jwtLookup.ok) {
          return res.status(jwtLookup.status).json({ error: jwtLookup.error });
        }
        req.auth = jwtLookup.auth;
        if (!(await enforceReadOnlyIfNeeded(jwtLookup.auth))) return;
        return next();
      }

      return res.status(401).json({ error: 'Authentication required' });
    } catch (err) {
      return res.status(401).json({ error: 'Authentication verification failed' });
    }
  };

  /**
   * Prevents IDOR / cross-company parameter tampering:
   * If a client supplies `?companyId=`, `?company_id=`, `X-Company-Id`, or body `companyId`/`company_id`
   * that differs from the authenticated session's active companyId, immediately reject with 403 and log!
   */
  const rejectCrossCompanyParams = async (req: Request, res: Response, next: NextFunction) => {
    const auth = req.auth;
    if (!auth) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const candidates: Array<[string, unknown]> = [
      ['query.companyId', req.query?.companyId],
      ['query.company_id', req.query?.company_id],
      ['header.x-company-id', req.headers['x-company-id']],
      ['body.companyId', req.body?.companyId],
      ['body.company_id', req.body?.company_id],
      ['params.companyId', req.params?.companyId],
    ];

    for (const [source, raw] of candidates) {
      if (raw === undefined || raw === null || raw === '') continue;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed !== auth.companyId) {
        await db.withSystemDb(async tx => {
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'CROSS_COMPANY_ATTEMPT',
            tableName: 'security_guard',
            recordId: Number.isInteger(parsed) ? parsed : 0,
            newValues: {
              source,
              attemptedCompanyId: String(raw),
              authorizedCompanyId: auth.companyId,
              path: req.originalUrl,
              method: req.method,
            },
          });
        });

        return res.status(403).json({
          error: 'Cross-company access denied. Use authenticated company switching to change tenant context.',
        });
      }
    }

    return next();
  };

  const requirePermission = (permission: Permission) => {
    return (req: Request, res: Response, next: NextFunction) => {
      const auth = req.auth;
      if (!auth) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (!hasPermission(auth.role, permission)) {
        logger.warn('permission_denied', {
          companyId: auth.companyId,
          userId: auth.userId,
          role: auth.role,
          permission,
          method: req.method,
          path: req.originalUrl,
        });
        if (/^(admin:|users:|audit:|accounts:rebuild|fiscal:|companies:settings)/.test(permission)) {
          void db.withCompanyDb(auth.companyId, tx =>
            writeAuditLog(tx, {
              companyId: auth.companyId,
              actorUserId: auth.userId,
              actorUsername: auth.username,
              action: 'PERMISSION_DENIED',
              tableName: 'security_guard',
              recordId: auth.userId,
              newValues: {
                role: auth.role,
                permission,
                method: req.method,
                path: req.originalUrl,
              },
            })
          ).catch(() => {});
        }
        return res.status(403).json({
          error: `Role '${auth.role}' lacks required permission '${permission}'`,
        });
      }
      return next();
    };
  };

  /**
   * Read/write permission pair: GET/HEAD/OPTIONS require `readPerm`, mutating
   * methods require `writePerm`. Keeps routers to a single guard line.
   */
  const requireReadOrWrite = (readPerm: Permission, writePerm: Permission) => {
    return (req: Request, res: Response, next: NextFunction) => {
      const perm = ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? readPerm : writePerm;
      return requirePermission(perm)(req, res, next);
    };
  };

  return {
    requireAuth,
    rejectCrossCompanyParams,
    requirePermission,
    requireReadOrWrite,
  };
}
