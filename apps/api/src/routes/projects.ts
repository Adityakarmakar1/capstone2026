import { Router, type Request, type Response } from 'express';
import { Project, type IProject } from '@siteiq/db';
import type { Types } from 'mongoose';
import { createProjectSchema } from '@siteiq/shared';
import { validateBody } from '../middleware/validate.js';
import { projectScopeDenied } from '../middleware/auth.js';
import { validateURLWithDNS } from '@siteiq/crawler';
import logger from '../logger.js';

type LeanProject = IProject & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };

const toProjectDTO = (p: LeanProject) => ({
  id: p._id.toString(),
  name: p.name,
  rootUrl: p.rootUrl,
  userId: p.userId.toString(),
  lastScanId: p.lastScanId?.toString() ?? null,
  lastScanStatus: p.lastScanStatus ?? null,
  lastScanAt: p.lastScanAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

const router: Router = Router();

/**
 * GET /api/v1/projects
 * List all projects for the authenticated user (newest first).
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;
    const scopedProjectId = (req as any).user.apiKeyProjectId;
    const projects = await Project.find(scopedProjectId ? { userId, _id: scopedProjectId } : { userId })
      .sort({ createdAt: -1 })
      .lean<LeanProject[]>();

    res.json({
      data: projects.map(toProjectDTO),
      total: projects.length,
    });
  } catch (err) {
    logger.error({ err }, 'Failed to list projects');
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list projects' } });
  }
});

/**
 * POST /api/v1/projects
 * Create a new project. Root URL is SSRF-validated.
 */
router.post('/', validateBody(createProjectSchema), async (req: Request, res: Response) => {
  if ((req as any).user.apiKeyProjectId) {
    res.status(403).json({ error: { code: 'INSUFFICIENT_SCOPE', message: 'Project-scoped API keys cannot create projects.' } });
    return;
  }
  const userId = (req as any).user.id;
  const { name, rootUrl } = req.body;

  // SSRF validate root URL
  const ssrfResult = await validateURLWithDNS(rootUrl);
  if (!ssrfResult.valid) {
    res.status(422).json({
      error: {
        code: 'SSRF_BLOCKED',
        message: `URL is not allowed: ${ssrfResult.reason}`,
      },
    });
    return;
  }

  try {
    const project = await Project.create({ userId, name, rootUrl });
    logger.info({ projectId: project._id.toString(), userId, name }, 'project.created');
    const dto = toProjectDTO(project as unknown as LeanProject);
    res.status(201).json({ data: dto });
  } catch (err) {
    logger.error({ err }, 'Failed to create project');
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create project' } });
  }
});

/**
 * GET /api/v1/projects/:id
 * Get a single project by ID (ownership enforced).
 */
router.get('/:id', async (req: Request, res: Response) => {
  const userId = (req as any).user.id;
  const project = await Project.findOne({ _id: req.params.id, userId }).lean<LeanProject>();

  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
    return;
  }

  res.json({ data: toProjectDTO(project) });
});

export default router;
