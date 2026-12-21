import express, { type Express } from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';
import logger from './logger.js';
import { randomUUID } from 'node:crypto';
import { requireUser, enforceApiKeyScopes } from './middleware/auth.js';
import authRouter, { accountRouter, apiKeysRouter } from './routes/auth.js';
import { errorHandler, notFoundHandler } from './middleware/validate.js';
import healthRouter from './routes/health.js';
import projectsRouter from './routes/projects.js';
import scansRouter, { projectScansRouter } from './routes/scans.js';
import findingsRouter, { rulesRouter } from './routes/findings.js';
import comparisonsRouter, { projectComparisonsRouter } from './routes/comparisons.js';
import openapiRouter from './routes/openapi.js';
import aiRouter, { findingAiRouter, scanAiRouter } from './routes/ai.js';
import { projectRepositoryRouter } from './routes/github.js';

export function createApp(): Express {
  const app: Express = express();

  // ─── Security & Core Middleware ──────────────────────────
  app.use(helmet());
  app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173', credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Request IDs: honour a sane inbound X-Request-Id, else mint one.
  // Echoed on every response and attached to request logs.
  app.use((req, res, next) => {
    const inbound = req.header('x-request-id');
    const id = inbound && /^[A-Za-z0-9._-]{1,128}$/.test(inbound) ? inbound : randomUUID();
    (req as any).id = id;
    res.setHeader('x-request-id', id);
    next();
  });

  // ─── Request logging ─────────────────────────────────────
  if (process.env.NODE_ENV !== 'test') {
    app.use(pinoHttp({
      logger,
      genReqId: (req) => (req as any).id,
      customSuccessMessage: (req, res) => `${req.method} ${req.url} → ${res.statusCode}`,
      customErrorMessage: (req, res, err) => `${req.method} ${req.url} → ${res.statusCode} — ${err.message}`,
      autoLogging: { ignore: (req) => req.url === '/health' },
    }));
  }

  // ─── Rate limiting ────────────────────────────────────────
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 200,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later.' } },
    standardHeaders: true,
    legacyHeaders: false,
  });

  const aiLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute — LLM calls cost quota
    max: 20,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many AI explanation requests, please wait.' } },
  });

  const scanLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 10,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many scans created, please wait.' } },
  });

  const githubLimiter = rateLimit({
    windowMs: 60 * 1000, // GitHub API quota is precious (60/hr unauthenticated)
    max: 10,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many repository requests, please wait.' } },
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many auth attempts, please try again later.' } },
    standardHeaders: true,
    legacyHeaders: false,
  });

  // ─── Public Routes ───────────────────────────────────────
  app.use('/health', healthRouter);
  app.use('/openapi.json', openapiRouter);
  app.use('/api/v1/auth', authLimiter, authRouter);

  // ─── Authenticated API Routes ────────────────────────────
  app.use('/api/v1', apiLimiter);
  app.use('/api/v1', requireUser);
  app.use('/api/v1', enforceApiKeyScopes);
  app.use('/api/v1/auth', accountRouter);
  app.use('/api/v1/api-keys', apiKeysRouter);
  app.use('/api/v1/projects/:projectId/scans', scanLimiter, projectScansRouter);
  app.use('/api/v1/projects/:projectId/comparisons', projectComparisonsRouter);
  app.use('/api/v1/projects/:projectId/repository', githubLimiter, projectRepositoryRouter);
  app.use('/api/v1/projects', projectsRouter);
  app.use('/api/v1/scans', scansRouter);
  app.use('/api/v1/comparisons', comparisonsRouter);
  app.use('/api/v1/ai', aiRouter);
  app.use('/api/v1/findings', aiLimiter, findingAiRouter);
  app.use('/api/v1/scans', scanAiRouter);
  app.use('/api/v1/findings', findingsRouter);
  app.use('/api/v1/rules', rulesRouter);

  // ─── Static web build (single-service hosting, e.g. Render) ──
  // When a web build is present, serve it same-origin so one free
  // service hosts UI + API + worker. API routes above win; unknown
  // non-API GETs fall back to the SPA. Absent locally (Vite serves
  // the UI) and in tests, so behaviour there is unchanged.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDist = [
    process.env.WEB_DIST_PATH,
    path.resolve(here, '../../web/dist'), // monorepo: apps/api/dist -> apps/web/dist
    path.resolve(here, '../web-dist'), // single-container layout
  ].find((p): p is string => !!p && existsSync(path.join(p, 'index.html')));
  if (webDist) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/health' || req.path === '/openapi.json') {
        return next();
      }
      res.sendFile(path.join(webDist, 'index.html'));
    });
    logger.info({ webDist }, 'Serving web build same-origin');
  }

  // ─── Error handlers (must be last) ──────────────────────
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
