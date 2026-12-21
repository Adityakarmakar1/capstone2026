import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env') });
dotenv.config();
import { type Express } from 'express';
import { connectDB, disconnectDB } from '@siteiq/db';
import logger from './logger.js';
import { initScanQueue, closeScanQueues } from './routes/scans.js';
import { createApp } from './app.js';
import { assertAuthConfig } from './auth/crypto.js';

const app: Express = createApp();

// ─── Bootstrap ───────────────────────────────────────────
async function start() {
  assertAuthConfig(); // fail fast if SITEIQ_JWT_SECRET missing in production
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

  // Bind 0.0.0.0 explicitly: hosted platforms (Render) inject PORT and
  // route external traffic to it.
  const server = app.listen(port, '0.0.0.0', () => {
    logger.info({ port, env: process.env.NODE_ENV }, `SiteIQ API listening on :${port}`);
    logger.info(`API docs: http://localhost:${port}/openapi.json`);
    logger.info(`Health:   http://localhost:${port}/health`);
  });

  // Graceful shutdown: stop accepting requests, drain in-flight ones,
  // close queues + DB. Hard-exit after 10s so deploys never hang.
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down API...');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeScanQueues();
    await disconnectDB();
    logger.info('API shutdown complete');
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
