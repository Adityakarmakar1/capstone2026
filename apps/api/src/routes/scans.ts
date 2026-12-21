import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Queue } from 'bullmq';
import { Project, Scan, Page, PageObservation, Finding, Repository, type IPage, type IFinding } from '@siteiq/db';
import type { Types } from 'mongoose';
import {
  createScanSchema,
  scanConfigSchema,
  findingsQuerySchema,
  ScanStatus,
  AnalysisStatus,
  AssessmentMode,
  redisConnectionFromUrl,
} from '@siteiq/shared';
import { analyzeScan } from '@siteiq/analyzers';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { projectScopeDenied } from '../middleware/auth.js';
import { validateURLWithDNS } from '@siteiq/crawler';
import { toFindingDTO } from './findings.js';
import logger, { createScanLogger } from '../logger.js';
import { createHash } from 'node:crypto';

type LeanPage = IPage & { _id: Types.ObjectId; createdAt: Date };
type LeanFinding = IFinding & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };

const router: Router = Router();
export const projectScansRouter: Router = Router({ mergeParams: true });

// BullMQ queues (shared with worker)
let scanQueue: Queue | null = null;
let analyzeQueue: Queue | null = null;

export function initScanQueue(redisUrl: string) {
  // Preserves username/password/TLS for managed Redis (Upstash rediss://).
  const connection = redisConnectionFromUrl(redisUrl);

  scanQueue = new Queue('scans', {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });

  analyzeQueue = new Queue('analyze', {
    connection,
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });
}

export type QueueHealth = 'connected' | 'disconnected' | 'not_initialized';

/** Honest Redis check for /health: actually PINGs via the BullMQ client. */
export async function checkQueueHealth(timeoutMs = 2000): Promise<QueueHealth> {
  if (!scanQueue) return 'not_initialized';
  try {
    const pong = await Promise.race([
      (async () => {
        const client: any = await scanQueue!.client;
        return client.ping();
      })(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('redis ping timeout')), timeoutMs)
      ),
    ]);
    return pong === 'PONG' ? 'connected' : 'disconnected';
  } catch {
    return 'disconnected';
  }
}

export async function closeScanQueues(): Promise<void> {
  const queues = [scanQueue, analyzeQueue].filter(Boolean) as Queue[];
  scanQueue = null;
  analyzeQueue = null;
  await Promise.allSettled(queues.map((q) => q.close()));
}

// ─── GET /api/v1/projects/:projectId/scans ───────────────

projectScansRouter.get('/', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;
  const { projectId } = req.params;

  const project = await Project.findOne({ _id: projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
    return;
  }

  const scans = await Scan.find({ projectId }).sort({ createdAt: -1 }).limit(50).lean();
  res.json({
    data: scans.map((s) => ({
      id: s._id.toString(),
      projectId: s.projectId.toString(),
      targetUrl: s.targetUrl,
      status: s.status,
      analysisStatus: s.analysisStatus ?? null,
      scores: s.scores ?? null,
      stats: s.stats,
      startedAt: s.startedAt?.toISOString() ?? null,
      finishedAt: s.finishedAt?.toISOString() ?? null,
      createdAt: (s as any).createdAt.toISOString(),
    })),
    total: scans.length,
  });
});

// ─── POST /api/v1/projects/:projectId/scans ──────────────

projectScansRouter.post(
  '/',
  validateBody(createScanSchema),
  async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { projectId } = req.params;
    const { targetUrl: rawTargetUrl, config: rawConfig } = req.body;

    // Ownership check
    const project = await Project.findOne({ _id: projectId, userId }).lean();
    if (!project || projectScopeDenied(req, (project as any)._id)) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
      return;
    }

    const targetUrl = rawTargetUrl || project.rootUrl;

    // Assessment mode guard
    if (rawConfig?.assessmentMode && rawConfig.assessmentMode !== AssessmentMode.EXTERNAL) {
      res.status(422).json({
        error: {
          code: 'NOT_AVAILABLE',
          message: `Assessment mode '${rawConfig.assessmentMode}' is not a scan mode. Website scans are 'external'; repository assessment runs separately via the GitHub agent (Phase 6).`,
        },
      });
      return;
    }

    // SSRF check at submit time
    const ssrfResult = await validateURLWithDNS(targetUrl);
    if (!ssrfResult.valid) {
      res.status(422).json({
        error: { code: 'SSRF_BLOCKED', message: `URL is not allowed: ${ssrfResult.reason}` },
      });
      return;
    }

    // Build config with server-side clamping
    const configDefaults = {
      maxPages: parseInt(process.env.SCAN_MAX_PAGES_DEFAULT || '25'),
      navigationTimeoutMs: parseInt(process.env.SCAN_NAV_TIMEOUT_MS_DEFAULT || '20000'),
      totalTimeoutMs: parseInt(process.env.SCAN_TOTAL_TIMEOUT_MS_DEFAULT || '300000'),
      concurrency: parseInt(process.env.SCAN_CONCURRENCY_DEFAULT || '2'),
    };

    const parsedConfig = scanConfigSchema.parse({
      ...configDefaults,
      ...rawConfig,
      // Hard clamp
      maxPages: Math.min(rawConfig?.maxPages ?? configDefaults.maxPages, parseInt(process.env.SCAN_MAX_PAGES_HARD || '100')),
      concurrency: Math.min(rawConfig?.concurrency ?? configDefaults.concurrency, parseInt(process.env.SCAN_CONCURRENCY_HARD || '4')),
    });

    // Idempotency-Key (Phase 8): safe retries for CI/API clients. Same key +
    // same request replays the original scan; same key + different request 409s.
    const idempotencyKey = (req.header('idempotency-key') || '').trim() || null;
    if (idempotencyKey && idempotencyKey.length > 128) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Idempotency-Key must be at most 128 characters' } });
      return;
    }
    const idempotencyRequestHash = idempotencyKey
      ? createHash('sha256').update(JSON.stringify({ targetUrl, config: parsedConfig })).digest('hex')
      : null;
    if (idempotencyKey) {
      const existing: any = await Scan.findOne({ projectId, idempotencyKey }).lean();
      if (existing) {
        if (existing.idempotencyRequestHash !== idempotencyRequestHash) {
          res.status(409).json({ error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Idempotency-Key was already used with a different request' } });
          return;
        }
        res.setHeader('Idempotent-Replayed', 'true');
        res.status(202).json({ data: { scanId: existing._id.toString(), replayed: true } });
        return;
      }
    }

    try {
      const scan = await Scan.create({
        projectId,
        targetUrl,
        status: ScanStatus.QUEUED,
        config: parsedConfig,
        scannerVersion: process.env.SCANNER_VERSION || '0.1.0',
        idempotencyKey,
        idempotencyRequestHash,
      });

      // Update project last scan status
      await Project.findByIdAndUpdate(projectId, {
        lastScanId: scan._id,
        lastScanStatus: ScanStatus.QUEUED,
        lastScanAt: new Date(),
      });

      // Enqueue job
      if (scanQueue) {
        await scanQueue.add('crawl', { scanId: scan._id.toString(), projectId }, {
          jobId: `scan-${scan._id.toString()}`,
        });
      } else {
        logger.warn('Scan queue not initialized — worker must poll manually');
      }

      const scanLog = createScanLogger(scan._id.toString(), projectId);
      scanLog.info({ targetUrl, config: parsedConfig }, 'scan.queued');

      res.status(202).json({ data: { scanId: scan._id.toString() } });
    } catch (err: any) {
      // Lost a race on the unique (projectId, idempotencyKey) index: replay.
      if (idempotencyKey && err?.code === 11000) {
        const existing: any = await Scan.findOne({ projectId, idempotencyKey }).lean();
        if (existing && existing.idempotencyRequestHash === idempotencyRequestHash) {
          res.setHeader('Idempotent-Replayed', 'true');
          res.status(202).json({ data: { scanId: existing._id.toString(), replayed: true } });
          return;
        }
      }
      logger.error({ err }, 'Failed to create scan');
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create scan' } });
    }
  }
);

// ─── GET /api/v1/scans/:id ───────────────────────────────

router.get('/:id', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;

  const scan = await Scan.findById(req.params.id).lean();
  if (!scan) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  // Ownership via project
  const project = await Project.findOne({ _id: scan.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  // Scope / coverage report (Blueprint Phase 3): what was actually checked,
  // derived from stored observation types, plus what was not run and why.
  const scanPageIds = await Page.find({ scanId: scan._id }).select('_id').lean();
  const observationTypes = await PageObservation.distinct('type', {
    $or: [{ scanId: scan._id }, { pageId: { $in: scanPageIds.map((p) => p._id) } }],
  });
  const externalObs = await PageObservation.findOne({ scanId: scan._id, type: 'external_metrics' })
    .sort({ createdAt: -1 })
    .lean();
  const externalMetrics = externalObs ? (externalObs.payload as Record<string, unknown>) : null;
  const ecommerceObs = observationTypes.includes('ecommerce')
    ? await PageObservation.find({ scanId: scan._id, type: 'ecommerce' }).select('payload').lean()
    : [];
  const commerceDetected = ecommerceObs.some(
    (o) => (o.payload as any)?.detection?.commerceDetected === true
  );
  const checksRun: string[] = [];
  const has = (type: string) => observationTypes.includes(type);
  if (has('meta')) checksRun.push('SEO metadata, headings, links, sitemap');
  if (has('accessibility')) checksRun.push('Accessibility (axe-core WCAG)');
  if (has('network_requests')) checksRun.push('Performance (response timing, page weight, images)');
  if (has('content')) checksRun.push('Content (thin, duplicate, readability)');
  if (has('ux') || has('console')) checksRun.push('UX (overflow, tap targets, console errors)');
  if (has('response_headers')) checksRun.push('Security headers, CSP, cookies, mixed content, forms, SRI');
  if (has('tls')) checksRun.push('TLS certificate and protocol');
  if (has('transport')) checksRun.push('HTTP to HTTPS transport redirect');
  if (commerceDetected) checksRun.push('E-commerce (product structured data, price/availability consistency, trust/policy links, checkout transport)');
  if (externalMetrics && !externalMetrics.error) checksRun.push('External lab/field metrics (PageSpeed Insights / CrUX)');
  const connectedRepo = await Repository.findOne({ projectId: scan.projectId }).lean();
  if (connectedRepo) {
    checksRun.push(
      `Repository assessment available separately (GitHub agent, Phase 6): ${(connectedRepo as any).owner}/${(connectedRepo as any).repo}`
    );
  }
  const checksNotRun = [
    { check: 'Authenticated assessment', reason: 'Only external mode is available; no authorized account connected.' },
    ...(connectedRepo
      ? []
      : [{ check: 'Repository assessment', reason: 'No GitHub repository connected.' }]),
    { check: 'AI explanation', reason: 'Available on demand per finding (Phase 4); not run automatically during the scan.' },
    { check: 'Before/after validation', reason: 'Available by comparing two completed scans of this project (Phase 7); manual fixed status alone is not re-observation.' },
  ];
  if (!commerceDetected) {
    checksNotRun.push({
      check: 'E-commerce analysis',
      reason: has('ecommerce')
        ? 'Not applicable: no commerce signals detected in this scan.'
        : 'Not captured for this scan (older scan without e-commerce observation).',
    });
  }
  if (!externalMetrics) {
    checksNotRun.push({
      check: 'External lab/field metrics',
      reason: 'Not enabled for this scan (set config.externalMetrics or SITEIQ_EXTERNAL_METRICS=1).',
    });
  } else if (externalMetrics.error) {
    checksNotRun.push({ check: 'External lab/field metrics', reason: String(externalMetrics.error) });
  }
  const scope = {
    assessmentMode: scan.config?.assessmentMode ?? 'external',
    targetUrl: scan.targetUrl,
    pagesCrawled: scan.stats?.pagesCrawled ?? 0,
    pagesFailed: scan.stats?.pagesFailed ?? 0,
    pagesSkipped: scan.stats?.pagesSkipped ?? 0,
    observationTypes,
    checksRun,
    checksNotRun,
    externalMetricsSource: externalMetrics && !externalMetrics.error ? String(externalMetrics.source ?? 'PageSpeed Insights') : null,
  };

  res.json({
    data: {
      id: scan._id.toString(),
      projectId: scan.projectId.toString(),
      targetUrl: scan.targetUrl,
      status: scan.status,
      analysisStatus: scan.analysisStatus ?? null,
      analyzerVersion: scan.analyzerVersion ?? null,
      analyzedAt: scan.analyzedAt?.toISOString() ?? null,
      scores: scan.scores ?? null,
      config: scan.config,
      scannerVersion: scan.scannerVersion,
      errorCode: scan.errorCode,
      errorMessage: scan.errorMessage,
      cancelRequestedAt: scan.cancelRequestedAt?.toISOString() ?? null,
      startedAt: scan.startedAt?.toISOString() ?? null,
      finishedAt: scan.finishedAt?.toISOString() ?? null,
      stats: scan.stats,
      scope,
      externalMetrics,
      createdAt: (scan as any).createdAt.toISOString(),
      updatedAt: (scan as any).updatedAt.toISOString(),
    },
  });
});

// ─── POST /api/v1/scans/:id/cancel ───────────────────────

router.post('/:id/cancel', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;

  const scan = await Scan.findById(req.params.id);
  if (!scan) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  const project = await Project.findOne({ _id: scan.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  const terminal = [ScanStatus.COMPLETED, ScanStatus.FAILED, ScanStatus.CANCELED];
  if (terminal.includes(scan.status as any)) {
    res.status(409).json({
      error: { code: 'ALREADY_TERMINAL', message: `Scan is already in terminal state: ${scan.status}` },
    });
    return;
  }

  scan.cancelRequestedAt = new Date();
  await scan.save();

  createScanLogger(scan._id.toString(), scan.projectId.toString()).info('scan.cancel_requested');

  res.json({ data: { scanId: scan._id.toString(), cancelRequestedAt: scan.cancelRequestedAt.toISOString() } });
});

// ─── GET /api/v1/scans/:id/pages ─────────────────────────

const pagesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['ok', 'error', 'skipped']).optional(),
  search: z.string().optional(),
});

router.get('/:id/pages', validateQuery(pagesQuerySchema), async (req: Request, res: Response) => {
  const userId = (req as any).user.id;
  const { page, limit, status, search } = (req as any).validatedQuery;

  const scan = await Scan.findById(req.params.id).lean();
  if (!scan) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  const project = await Project.findOne({ _id: scan.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  const filter: Record<string, any> = { scanId: scan._id };
  if (status) filter.status = status;
  if (search) filter.url = { $regex: search, $options: 'i' };

  const skip = (page - 1) * limit;
  const [pages, total] = await Promise.all([
    Page.find(filter).sort({ createdAt: 1 }).skip(skip).limit(limit).lean<LeanPage[]>(),
    Page.countDocuments(filter),
  ]);

  res.json({
    data: pages.map((p) => ({
      id: p._id.toString(),
      scanId: p.scanId.toString(),
      url: p.url,
      finalUrl: p.finalUrl,
      statusCode: p.statusCode,
      status: p.status,
      errorCode: p.errorCode,
      depth: p.depth,
      discoveredFrom: p.discoveredFrom,
      loadMs: p.loadMs,
      extractorErrors: p.extractorErrors ?? [],
      createdAt: (p as any).createdAt.toISOString(),
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
});

// ─── POST /api/v1/scans/:id/analyze ──────────────────────

router.post('/:id/analyze', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;

  const scan = await Scan.findById(req.params.id);
  if (!scan) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  const project = await Project.findOne({ _id: scan.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  if (scan.status === ScanStatus.QUEUED || scan.status === ScanStatus.RUNNING) {
    res.status(409).json({
      error: { code: 'SCAN_NOT_READY', message: `Cannot analyze scan while status is '${scan.status}'.` },
    });
    return;
  }

  scan.analysisStatus = AnalysisStatus.PENDING;
  await scan.save();

  if (analyzeQueue) {
    await analyzeQueue.add(
      'analyze',
      { scanId: scan._id.toString(), projectId: scan.projectId.toString() },
      { jobId: `analyze-${scan._id.toString()}-${Date.now()}` }
    );
  } else {
    await analyzeScan(scan._id.toString());
  }

  createScanLogger(scan._id.toString(), scan.projectId.toString()).info('analyze.requested');
  res.status(202).json({
    data: { scanId: scan._id.toString(), analysisStatus: AnalysisStatus.PENDING },
  });
});

// ─── GET /api/v1/scans/:id/findings ──────────────────────

router.get('/:id/findings', validateQuery(findingsQuerySchema), async (req: Request, res: Response) => {
  const userId = (req as any).user.id;
  const { category, severity, status, ruleId, search, page, limit } = (req as any).validatedQuery;

  const scan = await Scan.findById(req.params.id).lean();
  if (!scan) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  const project = await Project.findOne({ _id: scan.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  const filter: Record<string, any> = { scanId: scan._id };
  if (category) filter.category = category;
  if (severity) filter.severity = severity;
  if (status) filter.status = status;
  if (ruleId) filter.ruleId = ruleId;
  if (search) {
    filter.$or = [
      { title: { $regex: search, $options: 'i' } },
      { description: { $regex: search, $options: 'i' } },
      { ruleId: { $regex: search, $options: 'i' } },
    ];
  }

  const skip = (page - 1) * limit;
  const [findings, total, allScanFindings] = await Promise.all([
    Finding.find(filter)
      .sort({ affectedCount: -1, createdAt: 1 })
      .skip(skip)
      .limit(limit)
      .lean<LeanFinding[]>(),
    Finding.countDocuments(filter),
    Finding.find({ scanId: scan._id }).select('category severity status').lean(),
  ]);

  const countsByCategory: Record<string, number> = {};
  const countsBySeverity: Record<string, number> = {};
  const countsByStatus: Record<string, number> = { open: 0, fixed: 0, ignored: 0 };

  for (const item of allScanFindings) {
    countsByStatus[item.status] = (countsByStatus[item.status] ?? 0) + 1;
    if (item.status === 'open') {
      countsByCategory[item.category] = (countsByCategory[item.category] ?? 0) + 1;
      countsBySeverity[item.severity] = (countsBySeverity[item.severity] ?? 0) + 1;
    }
  }

  res.json({
    data: findings.map(toFindingDTO),
    summary: {
      scores: scan.scores ?? null,
      analysisStatus: scan.analysisStatus ?? null,
      analyzerVersion: scan.analyzerVersion ?? null,
      analyzedAt: scan.analyzedAt?.toISOString() ?? null,
      countsByCategory,
      countsBySeverity,
      countsByStatus,
    },
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
});

export default router;
