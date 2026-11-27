import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Queue } from 'bullmq';
import { Project, Scan, Page, PageObservation, type IPage } from '@siteiq/db';
import type { Types } from 'mongoose';
import { createScanSchema, scanConfigSchema, ScanStatus, AssessmentMode } from '@siteiq/shared';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { validateURLWithDNS } from '@siteiq/crawler';
import logger, { createScanLogger } from '../logger.js';

type LeanPage = IPage & { _id: Types.ObjectId; createdAt: Date };


const router: Router = Router();
export const projectScansRouter: Router = Router({ mergeParams: true });

// BullMQ queue (shared with worker)
let scanQueue: Queue | null = null;

export function initScanQueue(redisUrl: string) {
  const url = new URL(redisUrl);
  scanQueue = new Queue('scans', {
    connection: {
      host: url.hostname,
      port: parseInt(url.port || '6379'),
    },
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });
}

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
    if (!project) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
      return;
    }

    const targetUrl = rawTargetUrl || project.rootUrl;

    // Assessment mode guard
    if (rawConfig?.assessmentMode && rawConfig.assessmentMode !== AssessmentMode.EXTERNAL) {
      res.status(422).json({
        error: {
          code: 'NOT_AVAILABLE',
          message: `Assessment mode '${rawConfig.assessmentMode}' is not yet available. Only 'external' is supported in Phase 0/1.`,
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

    try {
      const scan = await Scan.create({
        projectId,
        targetUrl,
        status: ScanStatus.QUEUED,
        config: parsedConfig,
        scannerVersion: process.env.SCANNER_VERSION || '0.1.0',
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
    } catch (err) {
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
  if (!project) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
    return;
  }

  res.json({
    data: {
      id: scan._id.toString(),
      projectId: scan.projectId.toString(),
      targetUrl: scan.targetUrl,
      status: scan.status,
      config: scan.config,
      scannerVersion: scan.scannerVersion,
      errorCode: scan.errorCode,
      errorMessage: scan.errorMessage,
      cancelRequestedAt: scan.cancelRequestedAt?.toISOString() ?? null,
      startedAt: scan.startedAt?.toISOString() ?? null,
      finishedAt: scan.finishedAt?.toISOString() ?? null,
      stats: scan.stats,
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
  if (!project) {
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
  if (!project) {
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

export default router;
