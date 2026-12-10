import { Router, type Request, type Response } from 'express';
import { Finding, Project, Scan, type IFinding } from '@siteiq/db';
import type { Types } from 'mongoose';
import { Category, FindingStatus, updateFindingSchema, type Finding as FindingDTO } from '@siteiq/shared';
import { computeScores, registry } from '@siteiq/analyzers';
import { validateBody } from '../middleware/validate.js';
import { projectScopeDenied } from '../middleware/auth.js';
import logger from '../logger.js';

type LeanFinding = IFinding & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };

export function toFindingDTO(f: LeanFinding) {
  return {
    id: f._id.toString(),
    scanId: f.scanId.toString(),
    projectId: f.projectId.toString(),
    ruleId: f.ruleId,
    category: f.category,
    severity: f.severity,
    confidence: f.confidence,
    confidenceClass: (f as any).confidenceClass ?? 'confirmed_observation',
    owasp: registry.getRule(f.ruleId)?.metadata.owasp ?? null,
    title: f.title,
    description: f.description,
    evidence: f.evidence,
    fix: f.fix,
    affectedPages: f.affectedPages ?? [],
    affectedCount: f.affectedCount ?? 1,
    analyzerVersion: f.analyzerVersion,
    status: f.status,
    ignoreReason: f.ignoreReason ?? null,
    fingerprint: f.fingerprint,
    createdAt: f.createdAt?.toISOString?.() ?? new Date().toISOString(),
    updatedAt: f.updatedAt?.toISOString?.() ?? new Date().toISOString(),
  };
}

const router: Router = Router();

/**
 * PATCH /api/v1/findings/:id
 * Update finding status (open | fixed | ignored) and optional ignoreReason.
 * Recomputes scan scores immediately so score rings reflect suppressed/fixed items.
 */
router.patch('/:id', validateBody(updateFindingSchema), async (req: Request, res: Response) => {
  const userId = (req as any).user.id;
  const { status, ignoreReason } = req.body as { status: FindingStatus; ignoreReason?: string };

  const finding = await Finding.findById(req.params.id);
  if (!finding) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Finding not found' } });
    return;
  }

  const project = await Project.findOne({ _id: finding.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Finding not found' } });
    return;
  }

  finding.status = status;
  finding.ignoreReason = status === FindingStatus.IGNORED ? (ignoreReason ?? finding.ignoreReason ?? null) : null;
  await finding.save();

  // Recompute scan scores using updated finding statuses
  const [scan, allFindings] = await Promise.all([
    Scan.findById(finding.scanId).select('stats scores').lean(),
    Finding.find({ scanId: finding.scanId }).lean<LeanFinding[]>(),
  ]);

  const totalPages = scan?.stats?.pagesCrawled || 1;
  // E-commerce stays applicable if it was scored at analysis time (clean
  // commerce scans have no ecommerce findings to infer it from).
  const ecommerceApplicable =
    (scan as any)?.scores?.byCategory?.ecommerce !== undefined ||
    allFindings.some((f) => f.category === Category.ECOMMERCE);
  const scores = computeScores(allFindings as unknown as FindingDTO[], totalPages, {
    applicableCategories: ecommerceApplicable ? [Category.ECOMMERCE] : [],
  });
  await Scan.findByIdAndUpdate(finding.scanId, { scores });

  logger.info({ findingId: finding._id.toString(), status }, 'finding.status_updated');

  res.json({
    data: toFindingDTO(finding as unknown as LeanFinding),
    scores,
  });
});

export const rulesRouter: Router = Router();

/**
 * GET /api/v1/rules
 * List all registered analyzer rules and their metadata.
 */
rulesRouter.get('/', (_req: Request, res: Response) => {
  const rules = registry.getAllRuleMetadata();
  res.json({ data: rules, total: rules.length });
});

export default router;
