import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { AIRun, Finding, Project } from '@siteiq/db';
import { registry } from '@siteiq/analyzers';
import { validateBody } from '../middleware/validate.js';
import { projectScopeDenied } from '../middleware/auth.js';
import logger from '../logger.js';
import {
  PROMPT_VERSION,
  aiStatus,
  buildEvidencePack,
  createOpenAiCompatibleAdapter,
  evidenceHash,
  explainFinding,
  getAiConfig,
} from '../ai/explain.js';

const router: Router = Router();

function toRunDTO(run: any, cached = false) {
  return {
    id: run._id.toString(),
    findingId: run.findingId.toString(),
    scanId: run.scanId.toString(),
    projectId: run.projectId.toString(),
    provider: run.provider,
    model: run.model,
    promptVersion: run.promptVersion,
    inputHash: run.inputHash,
    evidenceRefs: run.evidenceRefs ?? [],
    status: run.status,
    explanation: run.output ?? null,
    usage: run.usage ?? null,
    latencyMs: run.latencyMs ?? null,
    errorMessage: run.errorMessage ?? null,
    cached,
    generatedAt: run.createdAt?.toISOString?.() ?? null,
  };
}

async function ownedFinding(req: Request, findingId: string) {
  const userId = (req as any).user.id;
  const finding: any = await Finding.findById(findingId).lean();
  if (!finding) return null;
  const project: any = await Project.findOne({ _id: finding.projectId, userId }).lean();
  return project && !projectScopeDenied(req, project._id) ? finding : null;
}

/** GET /api/v1/ai/status — configured or not (names only, never the key). */
router.get('/status', (_req: Request, res: Response) => {
  res.json({ data: aiStatus() });
});

const explainBody = z.object({ forceRefresh: z.boolean().optional() }).strict();

/**
 * POST /api/v1/findings/:id/explain
 * Evidence-only AI explanation of one stored finding (Phase 4).
 * Cached by finding + evidence hash + model + prompt version.
 */
export const findingAiRouter: Router = Router();

findingAiRouter.post(
  '/:id/explain',
  validateBody(explainBody),
  async (req: Request, res: Response) => {
    const finding = await ownedFinding(req, req.params.id);
    if (!finding) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Finding not found' } });
      return;
    }

    const config = getAiConfig();
    const rule = registry.getRule(finding.ruleId)?.metadata;
    const pack = buildEvidencePack(finding, rule ?? null);
    const inputHash = evidenceHash(pack);
    const base = {
      findingId: finding._id,
      scanId: finding.scanId,
      projectId: finding.projectId,
      provider: config.provider,
      model: config.model,
      promptVersion: PROMPT_VERSION,
      inputHash,
      evidenceRefs: pack.evidenceRefs,
    };

    if (!config.configured) {
      const run = await AIRun.create({
        ...base,
        status: 'not_configured',
        errorMessage: 'SITEIQ_AI_API_KEY is not set on the API server',
      });
      res.status(503).json({
        error: {
          code: 'AI_NOT_CONFIGURED',
          message:
            'AI explanations are not configured. Set SITEIQ_AI_API_KEY (a separate SiteIQ key) in the API .env and restart.',
        },
        data: toRunDTO(run),
      });
      return;
    }

    if (!req.body?.forceRefresh) {
      const cached: any = await AIRun.findOne({
        findingId: finding._id,
        inputHash,
        model: config.model,
        promptVersion: PROMPT_VERSION,
        status: 'success',
      })
        .sort({ createdAt: -1 })
        .lean();
      if (cached) {
        res.json({ data: toRunDTO(cached, true) });
        return;
      }
    }

    try {
      const outcome = await explainFinding(pack, createOpenAiCompatibleAdapter(config));
      const run = await AIRun.create({
        ...base,
        status: 'success',
        output: outcome.explanation,
        usage: outcome.usage,
        latencyMs: outcome.latencyMs,
      });
      logger.info(
        { findingId: finding._id.toString(), model: config.model, attempts: outcome.attempts },
        'ai.explain.success'
      );
      res.status(201).json({ data: toRunDTO(run) });
    } catch (err: any) {
      const message = String(err?.message || 'AI explanation failed').slice(0, 500);
      const run = await AIRun.create({ ...base, status: 'failed', errorMessage: message });
      logger.warn({ findingId: finding._id.toString(), err: message }, 'ai.explain.failed');
      res.status(502).json({
        error: { code: 'AI_PROVIDER_ERROR', message },
        data: toRunDTO(run),
      });
    }
  }
);

/** GET /api/v1/findings/:id/explanation — latest successful stored explanation. */
findingAiRouter.get('/:id/explanation', async (req: Request, res: Response) => {
  const finding = await ownedFinding(req, req.params.id);
  if (!finding) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Finding not found' } });
    return;
  }
  const run: any = await AIRun.findOne({ findingId: finding._id, status: 'success' })
    .sort({ createdAt: -1 })
    .lean();
  res.json({ data: run ? toRunDTO(run, true) : null, ai: aiStatus() });
});

/** GET /api/v1/findings/:id/ai-runs — trace history for one finding. */
findingAiRouter.get('/:id/ai-runs', async (req: Request, res: Response) => {
  const finding = await ownedFinding(req, req.params.id);
  if (!finding) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Finding not found' } });
    return;
  }
  const runs: any[] = await AIRun.find({ findingId: finding._id })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  res.json({ data: runs.map((r) => toRunDTO(r)) });
});

/** GET /api/v1/scans/:id/ai-runs — trace history for one scan. */
export const scanAiRouter: Router = Router();
scanAiRouter.get('/:id/ai-runs', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;
  const runs: any[] = await AIRun.find({ scanId: req.params.id })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  // Ownership: runs belong to a project; verify it belongs to the user.
  if (runs.length) {
    const project = await Project.findOne({ _id: runs[0].projectId, userId }).lean();
    if (!project || projectScopeDenied(req, (project as any)._id)) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Scan not found' } });
      return;
    }
  }
  res.json({ data: runs.map((r) => toRunDTO(r)) });
});

export default router;
