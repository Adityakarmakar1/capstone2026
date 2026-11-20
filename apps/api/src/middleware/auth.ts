import type { Request, Response, NextFunction } from 'express';
import { User, type IUser } from '@siteiq/db';
import type { Types } from 'mongoose';
import logger from '../logger.js';

export interface AuthUser {
  id: string;
  email: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/**
 * Phase 0 auth middleware.
 * Resolves a single seeded dev user from DEV_USER_EMAIL env.
 * Real sessions/OIDC will replace this in a later phase via one hook here.
 */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const email = process.env.DEV_USER_EMAIL || 'dev@siteiq.local';

  try {
    const leanUser = await User.findOne({ email }).lean<{ _id: Types.ObjectId; email: string }>();

    let userId: string;
    let userEmail: string;

    if (!leanUser) {
      // Auto-seed if missing (dev convenience)
      const created = await User.create({ email });
      userId  = created._id.toString();
      userEmail = created.email;
      logger.warn({ email }, 'Dev user not found; auto-created. Run `pnpm db:seed` to avoid this.');
    } else {
      userId  = leanUser._id.toString();
      userEmail = leanUser.email;
    }

    // Attach to request for all downstream handlers
    req.user = { id: userId, email: userEmail };
    next();
  } catch (err) {
    logger.error({ err }, 'Auth middleware error');
    res.status(500).json({
      error: { code: 'AUTH_ERROR', message: 'Authentication failed' },
    });
  }
}
