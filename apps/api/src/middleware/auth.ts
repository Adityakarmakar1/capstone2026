import type { Request, Response, NextFunction } from 'express';
import { ApiKey, User } from '@siteiq/db';
import logger from '../logger.js';
import { hashApiKey, isApiKey, verifyJwt } from '../auth/crypto.js';

export interface AuthUser {
  id: string;
  email: string;
  authMethod: 'jwt' | 'api_key' | 'dev';
  /** Present for API-key auth. */
  scopes?: string[];
  /** Present when the API key is restricted to one project. */
  apiKeyProjectId?: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function unauthorized(res: Response, message = 'Authentication required') {
  res.status(401).json({ error: { code: 'UNAUTHORIZED', message } });
}

export function devAuthEnabled(): boolean {
  return process.env.SITEIQ_DEV_AUTH === '1' && process.env.NODE_ENV !== 'production';
}

export function devUserEmail(): string {
  return (process.env.DEV_USER_EMAIL || 'dev@siteiq.local').toLowerCase();
}

/**
 * Phase 8 auth. Accepts, in order:
 *  1. `Authorization: Bearer <JWT>` (web session)
 *  2. `X-API-Key: siq_live_...` or `Authorization: Bearer siq_live_...`
 *  3. Seeded dev user — ONLY when SITEIQ_DEV_AUTH=1 and not production.
 * Anything else is 401. Supplied-but-invalid credentials never fall back.
 */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  try {
    const authHeader = req.header('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const apiKeyHeader = (req.header('x-api-key') || '').trim();
    const rawApiKey = apiKeyHeader || (isApiKey(bearer) ? bearer : '');

    if (rawApiKey) {
      const key: any = await ApiKey.findOne({ keyHash: hashApiKey(rawApiKey) }).lean();
      if (!key || key.revokedAt) {
        unauthorized(res, 'Invalid or revoked API key');
        return;
      }
      const owner: any = await User.findById(key.userId).lean();
      if (!owner) {
        unauthorized(res, 'Invalid or revoked API key');
        return;
      }
      // Best-effort usage stamp; never block the request on it.
      ApiKey.updateOne({ _id: key._id }, { $set: { lastUsedAt: new Date() } }).catch(() => undefined);
      req.user = {
        id: owner._id.toString(),
        email: owner.email,
        authMethod: 'api_key',
        scopes: key.scopes ?? ['read'],
        apiKeyProjectId: key.projectId ? key.projectId.toString() : null,
      };
      next();
      return;
    }

    if (bearer) {
      const payload = verifyJwt(bearer);
      if (!payload) {
        unauthorized(res, 'Invalid or expired session');
        return;
      }
      const user: any = await User.findById(payload.sub).lean();
      if (!user) {
        unauthorized(res, 'Invalid or expired session');
        return;
      }
      req.user = { id: user._id.toString(), email: user.email, authMethod: 'jwt' };
      next();
      return;
    }

    if (devAuthEnabled()) {
      const email = devUserEmail();
      let user: any = await User.findOne({ email }).lean();
      if (!user) {
        const created: any = await User.create({ email });
        user = { _id: created._id, email: created.email };
        logger.warn({ email }, 'Dev user auto-created (SITEIQ_DEV_AUTH=1, local only).');
      }
      req.user = { id: user._id.toString(), email: user.email, authMethod: 'dev' };
      next();
      return;
    }

    unauthorized(res);
  } catch (err) {
    logger.error({ err }, 'Auth middleware error');
    res.status(500).json({ error: { code: 'AUTH_ERROR', message: 'Authentication failed' } });
  }
}

/** Read-scoped API keys may not mutate. JWT/dev sessions are unaffected. */
export function enforceApiKeyScopes(req: Request, res: Response, next: NextFunction) {
  const user = req.user;
  if (user?.authMethod === 'api_key') {
    const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    if (mutating && !(user.scopes ?? []).includes('write')) {
      res.status(403).json({
        error: { code: 'INSUFFICIENT_SCOPE', message: 'This API key is read-only; a write-scoped key is required.' },
      });
      return;
    }
  }
  next();
}

/** API keys must not manage credentials — session (JWT/dev) auth only. */
export function requireSessionAuth(req: Request, res: Response, next: NextFunction) {
  if (req.user?.authMethod === 'api_key') {
    res.status(403).json({
      error: { code: 'SESSION_REQUIRED', message: 'API keys cannot manage API keys; log in with your account.' },
    });
    return;
  }
  next();
}

/**
 * True when a project-scoped API key is being used outside its project.
 * Routes answer 404 (same as not-owned) so existence isn't leaked.
 */
export function projectScopeDenied(req: Request, projectId: unknown): boolean {
  const scoped = req.user?.apiKeyProjectId;
  return Boolean(scoped) && scoped !== String(projectId);
}
