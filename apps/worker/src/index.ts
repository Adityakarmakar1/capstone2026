import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env') });
dotenv.config();
import { Worker, Queue, type Job } from 'bullmq';
import pino from 'pino';
import { connectDB, disconnectDB, Scan, Project } from '@siteiq/db';
import { AnalysisStatus, ScanStatus, redisConnectionFromUrl } from '@siteiq/shared';
import { crawlSite } from '@siteiq/crawler';
import { analyzeScan } from '@siteiq/analyzers';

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
let analyzeQueue: Queue | null = null;

// ─── Crawl Job Processor ─────────────────────────────────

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

  const abortController = new AbortController();
  activeAbortControllers.set(job.id!, abortController);

  const heartbeatTimer = setInterval(async () => {
    try {
      const current = await Scan.findById(scanId).select('stats.pagesCrawled').lean();
      await job.updateProgress(current?.stats?.pagesCrawled ?? 0);
    } catch { /* ignore */ }
  }, HEARTBEAT_INTERVAL_MS);

  try {
    const result = await crawlSite(scan, abortController);

    clearInterval(heartbeatTimer);
    activeAbortControllers.delete(job.id!);

    const shouldAnalyze =
      (result.status === 'completed' || result.status === 'canceled') &&
      (result.stats.pagesCrawled > 0 || result.stats.pagesFailed > 0);

    const statusUpdate: Record<string, unknown> = {
      status: result.status as ScanStatus,
      finishedAt: new Date(),
    };
    if (result.errorCode) {
      statusUpdate.errorCode = result.errorCode;
      statusUpdate.errorMessage = result.errorMessage ?? null;
    }
    if (shouldAnalyze) {
      statusUpdate.analysisStatus = AnalysisStatus.PENDING;
    }

    await Scan.findByIdAndUpdate(scanId, { $set: statusUpdate });

    // Update project's last scan status
    await Project.findByIdAndUpdate(projectId, {
      lastScanStatus: result.status,
      lastScanAt: new Date(),
    });

    if (shouldAnalyze && analyzeQueue) {
      await analyzeQueue.add(
        'analyze',
        { scanId, projectId },
        { jobId: `analyze-${scanId}-${Date.now()}` }
      );
      jobLogger.info('analyze.queued');
    }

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

    await Scan.findByIdAndUpdate(scanId, {
      $set: {
        status: ScanStatus.FAILED,
        finishedAt: new Date(),
        errorCode: 'internal_error',
        errorMessage: message,
      },
    });

    await Project.findByIdAndUpdate(projectId, { lastScanStatus: ScanStatus.FAILED });

    throw err;
  }
}

// ─── Analyze Job Processor ───────────────────────────────

async function processAnalyzeJob(job: Job) {
  const { scanId, projectId } = job.data as { scanId: string; projectId: string };
  const jobLogger = logger.child({ scanId, projectId, jobId: job.id });
  jobLogger.info('analyze.started');

  const result = await analyzeScan(scanId);
  jobLogger.info(
    { totalFindings: result.scores.totalFindings, overallScore: result.scores.overall },
    'analyze.completed'
  );

  return {
    totalFindings: result.scores.totalFindings,
    overallScore: result.scores.overall,
  };
}

// ─── Bootstrap ───────────────────────────────────────────

async function start() {
  await connectDB(MONGODB_URI);

  // Preserves username/password/TLS for managed Redis (Upstash rediss://).
  const connection = redisConnectionFromUrl(REDIS_URL);

  analyzeQueue = new Queue('analyze', {
    connection,
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });

  // Free-tier hosts (512MB) run API + worker + Chromium in one container:
  // WORKER_CRAWL_CONCURRENCY=1 / WORKER_ANALYZE_CONCURRENCY=1 there.
  const crawlConcurrency = parseInt(process.env.WORKER_CRAWL_CONCURRENCY || '2');
  const analyzeConcurrency = parseInt(process.env.WORKER_ANALYZE_CONCURRENCY || '4');

  const crawlWorker = new Worker('scans', processCrawlJob, {
    connection,
    concurrency: crawlConcurrency,
    lockDuration: 60000,
    lockRenewTime: HEARTBEAT_INTERVAL_MS,
  });

  const analyzeWorker = new Worker('analyze', processAnalyzeJob, {
    connection,
    concurrency: analyzeConcurrency,
    lockDuration: 60000,
  });

  crawlWorker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, ...result }, 'job.completed');
  });

  crawlWorker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err: err.message }, 'job.failed');
  });

  crawlWorker.on('error', (err) => {
    logger.error({ err }, 'worker.error');
  });

  analyzeWorker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err: err.message }, 'analyze_job.failed');
  });

  analyzeWorker.on('error', (err) => {
    logger.error({ err }, 'analyze_worker.error');
  });

  logger.info({ crawlConcurrency, analyzeConcurrency }, '🚀 SiteIQ Worker started');

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Worker shutting down...');
    const force = setTimeout(() => process.exit(1), 30_000);
    force.unref();

    for (const [jobId, controller] of activeAbortControllers) {
      logger.info({ jobId }, 'Aborting active scan');
      controller.abort();
    }

    await Promise.all([crawlWorker.close(), analyzeWorker.close(), analyzeQueue?.close()]);
    await disconnectDB();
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
