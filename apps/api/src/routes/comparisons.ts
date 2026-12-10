import { Router, type Request, type Response } from 'express';
import {
  Comparison,
  Finding,
  Project,
  Scan,
  type IComparison,
  type IFinding,
  type IScan,
} from '@siteiq/db';
import type { Types } from 'mongoose';
import {
  createComparisonSchema,
  type ComparisonFindingInput,
  type ComparisonScanMeta,
} from '@siteiq/shared';
import { compareScans, comparisonRejectionReasons } from '@siteiq/analyzers';
import { validateBody } from '../middleware/validate.js';
import { projectScopeDenied } from '../middleware/auth.js';
import logger from '../logger.js';

type LeanScan = IScan & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
type LeanFinding = IFinding & { _id: Types.ObjectId };
type LeanComparison = IComparison & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };

export const projectComparisonsRouter: Router = Router({ mergeParams: true });
const router: Router = Router();

function toScanMeta(scan: LeanScan): ComparisonScanMeta {
  return {
    id: scan._id.toString(),
    projectId: scan.projectId.toString(),
    targetUrl: scan.targetUrl,
    status: scan.status,
    analysisStatus: scan.analysisStatus ?? null,
    scannerVersion: scan.scannerVersion ?? null,
    analyzerVersion: scan.analyzerVersion ?? null,
    scores: scan.scores ?? null,
    config: scan.config ?? null,
    stats: scan.stats
      ? {
          pagesCrawled: scan.stats.pagesCrawled,
          pagesFailed: scan.stats.pagesFailed,
          pagesSkipped: scan.stats.pagesSkipped,
          terminatedBy: scan.stats.terminatedBy ?? null,
        }
      : null,
    createdAt: scan.createdAt?.toISOString(),
  };
}

function toFindingInput(f: LeanFinding): ComparisonFindingInput {
  return {
    fingerprint: f.fingerprint,
    ruleId: f.ruleId,
    category: f.category,
    severity: f.severity,
    title: f.title,
    status: f.status,
    affectedCount: f.affectedCount ?? 1,
    affectedPages: (f.affectedPages ?? []).map((p) => ({ pageId: p.pageId, url: p.url })),
    evidence: f.evidence,
  };
}

function scanSummary(scan: LeanScan) {
  return {
    id: scan._id.toString(),
    targetUrl: scan.targetUrl,
    status: scan.status,
    analysisStatus: scan.analysisStatus ?? null,
    scannerVersion: scan.scannerVersion,
    analyzerVersion: scan.analyzerVersion ?? null,
    scores: scan.scores ?? null,
    pagesCrawled: scan.stats?.pagesCrawled ?? 0,
    createdAt: scan.createdAt.toISOString(),
    finishedAt: scan.finishedAt?.toISOString() ?? null,
  };
}

async function toComparisonDTO(c: LeanComparison, includeGroups: boolean) {
  const [baseline, target] = await Promise.all([
    Scan.findById(c.baselineScanId).lean<LeanScan>(),
    Scan.findById(c.targetScanId).lean<LeanScan>(),
  ]);
  return {
    id: c._id.toString(),
    projectId: c.projectId.toString(),
    baselineScanId: c.baselineScanId.toString(),
    targetScanId: c.targetScanId.toString(),
    baseline: baseline ? scanSummary(baseline) : null,
    target: target ? scanSummary(target) : null,
    verdict: c.verdict,
    summary: c.summary,
    scoreDeltas: c.scoreDeltas,
    warnings: c.warnings ?? [],
    ...(includeGroups ? { groups: c.groups } : {}),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/**
 * POST /api/v1/projects/:projectId/comparisons
 * Compare two completed scans of the same project by finding fingerprint.
 * Incomparable pairs (different project, non-completed, analysis unfinished)
 * are rejected 422; softer scope differences return warnings on the result.
 */
projectComparisonsRouter.post(
  '/',
  validateBody(createComparisonSchema),
  async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { projectId } = req.params;
    const { baselineScanId, targetScanId } = req.body as {
      baselineScanId: string;
      targetScanId: string;
    };

    try {
      const project = await Project.findOne({ _id: projectId, userId }).lean();
      if (!project || projectScopeDenied(req, (project as any)._id)) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
        return;
      }

      const [baseline, target] = await Promise.all([
        Scan.findById(baselineScanId).lean<LeanScan>(),
        Scan.findById(targetScanId).lean<LeanScan>(),
      ]);
      if (!baseline || !target) {
        res.status(404).json({
          error: {
            code: 'NOT_FOUND',
            message: !baseline ? 'Baseline scan not found' : 'Target scan not found',
          },
        });
        return;
      }

      // Both scans must belong to this project (ownership + comparability).
      const reasons = comparisonRejectionReasons(toScanMeta(baseline), toScanMeta(target));
      if (
        baseline.projectId.toString() !== projectId ||
        target.projectId.toString() !== projectId
      ) {
        reasons.push('Both scans must belong to this project.');
      }
      if (reasons.length > 0) {
        res.status(422).json({
          error: {
            code: 'COMPARISON_NOT_COMPARABLE',
            message: reasons[0],
            details: { reasons },
          },
        });
        return;
      }

      const [baselineFindings, targetFindings] = await Promise.all([
        Finding.find({ scanId: baseline._id }).lean<LeanFinding[]>(),
        Finding.find({ scanId: target._id }).lean<LeanFinding[]>(),
      ]);

      const result = compareScans({
        baseline: { scan: toScanMeta(baseline), findings: baselineFindings.map(toFindingInput) },
        target: { scan: toScanMeta(target), findings: targetFindings.map(toFindingInput) },
      });

      const comparison = await Comparison.create({
        projectId,
        baselineScanId: baseline._id,
        targetScanId: target._id,
        verdict: result.verdict,
        summary: result.summary,
        scoreDeltas: result.scoreDeltas,
        warnings: result.warnings,
        groups: result.groups,
      });

      logger.info(
        {
          comparisonId: comparison._id.toString(),
          projectId,
          baselineScanId,
          targetScanId,
          verdict: result.verdict,
          warnings: result.warnings.map((w) => w.code),
        },
        'comparison.created'
      );

      res
        .status(201)
        .json({ data: await toComparisonDTO(comparison as unknown as LeanComparison, true) });
    } catch (err) {
      logger.error({ err }, 'Failed to create comparison');
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create comparison' } });
    }
  }
);

/**
 * GET /api/v1/projects/:projectId/comparisons
 * Remediation history for a project, newest first (summaries only).
 */
projectComparisonsRouter.get('/', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;
  const { projectId } = req.params;

  const project = await Project.findOne({ _id: projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
    return;
  }

  const comparisons = await Comparison.find({ projectId })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean<LeanComparison[]>();

  res.json({
    data: await Promise.all(comparisons.map((c) => toComparisonDTO(c, false))),
    total: comparisons.length,
  });
});

/**
 * GET /api/v1/comparisons/:id
 * One comparison with grouped findings (resolved/new/persisting/escalated).
 */
router.get('/:id', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;

  const comparison = await Comparison.findById(req.params.id).lean<LeanComparison>();
  if (!comparison) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Comparison not found' } });
    return;
  }

  const project = await Project.findOne({ _id: comparison.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Comparison not found' } });
    return;
  }

  res.json({ data: await toComparisonDTO(comparison, true) });
});

export default router;
