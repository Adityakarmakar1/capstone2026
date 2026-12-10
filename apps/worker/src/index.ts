import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env') });
dotenv.config();
import { Worker, Queue, type Job } from 'bullmq';
import pino from 'pino';
import { connectDB } from '@siteiq/db';
import { Scan, Project } from '@siteiq/db';
import { ScanStatus } from '@siteiq/shared';
import { crawlSite } from '@siteiq/crawler';

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport: process.env.NODE_ENV !== 'production'
    ? { target: 'pino-pretty', options: { colorize: true } }
    : undefined,
});

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/siteiq';
const HEARTBEAT_INTERVAL_MS = 5000;

// Active AbortControllers per job (for cancellation)
const activeAbortControllers = new Map<string, AbortController>();

// ─── Job Processor ───────────────────────────────────────

async function processCrawlJob(job: Job) {
  const { scanId, projectId } = job.data as { scanId: string; projectId: string };

  const jobLogger = logger.child({ scanId, projectId, jobId: job.id });
  jobLogger.info('job.claimed');

  const scan = await Scan.findById(scanId);
  if (!scan) {
    throw new Error(`Scan ${scanId} not found`);
  }

  // Mark as running
  scan.status = ScanStatus.RUNNING;
  scan.startedAt = new Date();
  await scan.save();

  jobLogger.info('scan.started');

  // Heartbeat: update job progress periodically
  const abortController = new AbortController();
  activeAbortControllers.set(job.id!, abortController);

  const heartbeatTimer = setInterval(async () => {
    try {
      await job.updateProgress(scan.stats?.pagesCrawled ?? 0);
    } catch { /* ignore */ }
  }, HEARTBEAT_INTERVAL_MS);

  try {
    const result = await crawlSite(scan, abortController, async (stats) => {
      // Persist progress incrementally
      await Scan.findByIdAndUpdate(scanId, { stats });
    });

    clearInterval(heartbeatTimer);
    activeAbortControllers.delete(job.id!);

    // Final status update
    scan.status = result.status as ScanStatus;
    scan.finishedAt = new Date();
    scan.stats = result.stats as any;

    if (result.errorCode) {
      scan.errorCode = result.errorCode;
      scan.errorMessage = result.errorMessage ?? null;
    }

    await scan.save();

    // Update project's last scan status
    await Project.findByIdAndUpdate(projectId, {
      lastScanStatus: result.status,
      lastScanAt: new Date(),
    });

    jobLogger.info(
      { status: result.status, pagesCrawled: result.stats.pagesCrawled },
      result.status === 'completed' ? 'scan.completed' : `scan.${result.status}`
    );

    return { status: result.status, stats: result.stats };
  } catch (err) {
    clearInterval(heartbeatTimer);
    activeAbortControllers.delete(job.id!);

    const message = err instanceof Error ? err.message : 'Unknown error';
    jobLogger.error({ err }, 'scan.failed');

    scan.status = ScanStatus.FAILED;
    scan.finishedAt = new Date();
    scan.errorCode = 'internal_error';
    scan.errorMessage = message;
    await scan.save();

    await Project.findByIdAndUpdate(projectId, { lastScanStatus: ScanStatus.FAILED });

    throw err;
  }
}

// ─── Bootstrap ───────────────────────────────────────────

async function start() {
  await connectDB(MONGODB_URI);

  const redisUrl = new URL(REDIS_URL);
  const connection = {
    host: redisUrl.hostname,
    port: parseInt(redisUrl.port || '6379'),
  };

  const worker = new Worker('scans', processCrawlJob, {
    connection,
    concurrency: 2, // Max 2 concurrent scan jobs per worker process
    lockDuration: 60000, // 60s job lock
    lockRenewTime: HEARTBEAT_INTERVAL_MS,
  });

  worker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, ...result }, 'job.completed');
  });

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err: err.message }, 'job.failed');
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'worker.error');
  });

  logger.info({ concurrency: 2 }, '🚀 SiteIQ Worker started');

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Worker shutting down...');

    // Abort all active scans
    for (const [jobId, controller] of activeAbortControllers) {
      logger.info({ jobId }, 'Aborting active scan');
      controller.abort();
    }

    await worker.close();
    logger.info('Worker drained and closed');
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  logger.error({ err }, 'Failed to start worker');
  process.exit(1);
});
