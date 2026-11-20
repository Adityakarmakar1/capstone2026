import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';
import { connectDB } from '@siteiq/db';
import logger from './logger.js';
import { requireUser } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/validate.js';
import healthRouter from './routes/health.js';
import projectsRouter from './routes/projects.js';
import scansRouter, { initScanQueue } from './routes/scans.js';
import openapiRouter from './routes/openapi.js';

const app = express();

// ─── Security & Core Middleware ──────────────────────────
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173', credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// ─── Request logging ─────────────────────────────────────
app.use(pinoHttp({
  logger,
  customSuccessMessage: (req, res) => `${req.method} ${req.url} → ${res.statusCode}`,
  customErrorMessage: (req, res, err) => `${req.method} ${req.url} → ${res.statusCode} — ${err.message}`,
  autoLogging: { ignore: (req) => req.url === '/health' },
}));

// ─── Rate limiting ────────────────────────────────────────
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later.' } },
  standardHeaders: true,
  legacyHeaders: false,
});

const scanLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many scans created, please wait.' } },
});

// ─── Public Routes ───────────────────────────────────────
app.use('/health', healthRouter);
app.use('/openapi.json', openapiRouter);

// ─── Authenticated API Routes ────────────────────────────
app.use('/api/v1', apiLimiter);
app.use('/api/v1', requireUser);
app.use('/api/v1/projects', projectsRouter);
app.use('/api/v1/projects/:projectId/scans', scanLimiter);
app.use('/api/v1/scans', scansRouter);

// ─── Error handlers (must be last) ──────────────────────
app.use(notFoundHandler);
app.use(errorHandler);

// ─── Bootstrap ───────────────────────────────────────────
async function start() {
  const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/siteiq';
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const port = parseInt(process.env.PORT || '4000');

  // Connect DB
  await connectDB(mongoUri);

  // Init scan queue
  try {
    initScanQueue(redisUrl);
    logger.info('BullMQ scan queue initialized');
  } catch (err) {
    logger.warn({ err }, 'Failed to init scan queue — worker integration unavailable');
  }

  app.listen(port, () => {
    logger.info({ port, env: process.env.NODE_ENV }, `SiteIQ API listening on :${port}`);
    logger.info(`API docs: http://localhost:${port}/openapi.json`);
    logger.info(`Health:   http://localhost:${port}/health`);
  });

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down API...');
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  logger.error({ err }, 'Failed to start API');
  process.exit(1);
});

export default app;
