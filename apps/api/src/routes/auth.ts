import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { ApiKey, Project, User } from '@siteiq/db';
import { validateBody } from '../middleware/validate.js';
import { devUserEmail, requireSessionAuth } from '../middleware/auth.js';
import { generateApiKey, hashPassword, signJwt, verifyPassword } from '../auth/crypto.js';
import logger from '../logger.js';

const router: Router = Router();

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
}).strict();

function sessionResponse(user: { _id: unknown; email: string }, claimedDevData = false) {
  const id = String((user as any)._id);
  return {
    token: signJwt({ id, email: user.email }),
    user: { id, email: user.email },
    claimedDevData,
  };
}

/**
 * POST /api/v1/auth/register
 * First-run migration: if the seeded dev user exists with no password and
 * no real account exists yet, the first registration adopts that account
 * (same user id, so all existing projects/scans stay owned) and sets the
 * registering email + password on it. Registering with DEV_USER_EMAIL
 * itself claims it the same way. After that, registration is ordinary.
 */
router.post('/register', validateBody(credentialsSchema), async (req: Request, res: Response) => {
  const { email, password } = req.body as z.infer<typeof credentialsSchema>;
  try {
    const existing: any = await User.findOne({ email }).select('+passwordHash').lean();
    if (existing?.passwordHash) {
      res.status(409).json({ error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists. Try logging in.' } });
      return;
    }

    const passwordHash = await hashPassword(password);

    if (existing && email === devUserEmail()) {
      const claimed: any = await User.findOneAndUpdate(
        { _id: existing._id, passwordHash: null },
        { $set: { passwordHash } },
        { new: true }
      ).lean();
      if (claimed) {
        logger.info({ userId: claimed._id.toString() }, 'auth.dev_user_claimed');
        res.status(201).json({ data: sessionResponse(claimed, true) });
        return;
      }
    }

    if (!existing) {
      const passwordUsers = await User.countDocuments({ passwordHash: { $exists: true, $ne: null } });
      if (passwordUsers === 0) {
        const devEmail = devUserEmail();
        if (email !== devEmail) {
          const devUser: any = await User.findOne({ email: devEmail }).select('+passwordHash').lean();
          if (devUser && !devUser.passwordHash) {
            const claimed: any = await User.findOneAndUpdate(
              { _id: devUser._id, passwordHash: null },
              { $set: { email, passwordHash } },
              { new: true }
            ).lean();
            if (claimed) {
              logger.info({ userId: claimed._id.toString() }, 'auth.dev_data_adopted');
              res.status(201).json({ data: sessionResponse(claimed, true) });
              return;
            }
          }
        }
      }
      const created: any = await User.create({ email, passwordHash });
      logger.info({ userId: created._id.toString() }, 'auth.registered');
      res.status(201).json({ data: sessionResponse(created) });
      return;
    }

    // Passwordless non-dev account: should not exist; refuse to hand it over
    // to whoever knows the email.
    res.status(409).json({ error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists. Try logging in.' } });
  } catch (err: any) {
    if (err?.code === 11000) {
      res.status(409).json({ error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists. Try logging in.' } });
      return;
    }
    logger.error({ err }, 'Register failed');
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Registration failed' } });
  }
});

/** POST /api/v1/auth/login — generic errors, no user enumeration. */
router.post('/login', validateBody(credentialsSchema), async (req: Request, res: Response) => {
  const { email, password } = req.body as z.infer<typeof credentialsSchema>;
  try {
    const user: any = await User.findOne({ email }).select('+passwordHash').lean();
    const ok = await verifyPassword(password, user?.passwordHash ?? null);
    if (!user || !ok) {
      res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } });
      return;
    }
    res.json({ data: sessionResponse(user) });
  } catch (err) {
    logger.error({ err }, 'Login failed');
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Login failed' } });
  }
});

export default router;

/** Authenticated account routes (mounted behind requireUser). */
export const accountRouter: Router = Router();

accountRouter.get('/me', (req: Request, res: Response) => {
  res.json({
    data: {
      id: req.user!.id,
      email: req.user!.email,
      authMethod: req.user!.authMethod,
      scopes: req.user!.scopes ?? null,
    },
  });
});

/** Stateless JWT: logout is client-side token discard; endpoint confirms. */
accountRouter.post('/logout', (_req: Request, res: Response) => {
  res.json({ data: { loggedOut: true } });
});

// ─── API keys (session auth only) ────────────────────────

const createKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(['read', 'write'])).min(1).default(['read']),
  projectId: z.string().trim().min(1).nullable().optional(),
}).strict();

function keyDTO(key: any) {
  return {
    id: key._id.toString(),
    name: key.name,
    prefix: key.prefix,
    scopes: key.scopes,
    projectId: key.projectId ? key.projectId.toString() : null,
    lastUsedAt: key.lastUsedAt?.toISOString?.() ?? null,
    revokedAt: key.revokedAt?.toISOString?.() ?? null,
    createdAt: key.createdAt?.toISOString?.() ?? null,
  };
}

export const apiKeysRouter: Router = Router();
apiKeysRouter.use(requireSessionAuth);

/** POST /api/v1/api-keys — raw key returned exactly once. */
apiKeysRouter.post('/', validateBody(createKeySchema), async (req: Request, res: Response) => {
  const { name, scopes, projectId } = req.body as z.infer<typeof createKeySchema>;
  const userId = req.user!.id;
  try {
    if (projectId) {
      const project = await Project.findOne({ _id: projectId, userId }).lean();
      if (!project) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
        return;
      }
    }
    const { rawKey, prefix, keyHash } = generateApiKey();
    const created: any = await ApiKey.create({
      userId,
      projectId: projectId ?? null,
      name,
      prefix,
      keyHash,
      scopes: [...new Set(scopes)],
    });
    logger.info({ userId, apiKeyId: created._id.toString(), scopes }, 'api_key.created');
    res.status(201).json({ data: { ...keyDTO(created), key: rawKey } });
  } catch (err) {
    logger.error({ err }, 'API key creation failed');
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create API key' } });
  }
});

/** GET /api/v1/api-keys — metadata only, never hashes or raw keys. */
apiKeysRouter.get('/', async (req: Request, res: Response) => {
  const keys: any[] = await ApiKey.find({ userId: req.user!.id }).sort({ createdAt: -1 }).lean();
  res.json({ data: keys.map(keyDTO), total: keys.length });
});

/** DELETE /api/v1/api-keys/:id — revoke (idempotent-ish: 404 if not yours/already revoked). */
apiKeysRouter.delete('/:id', async (req: Request, res: Response) => {
  const revoked: any = await ApiKey.findOneAndUpdate(
    { _id: req.params.id, userId: req.user!.id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { new: true }
  ).lean();
  if (!revoked) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API key not found or already revoked' } });
    return;
  }
  logger.info({ userId: req.user!.id, apiKeyId: revoked._id.toString() }, 'api_key.revoked');
  res.json({ data: keyDTO(revoked) });
});
