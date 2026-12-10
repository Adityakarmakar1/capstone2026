import { Router, type Request, type Response } from 'express';
import {
  Finding,
  Project,
  RepoAnalysis,
  Repository,
  Scan,
  type IRepoAnalysis,
  type IRepository,
} from '@siteiq/db';
import type { Types } from 'mongoose';
import { analyzeRepositorySchema, connectRepositorySchema } from '@siteiq/shared';
import { validateBody } from '../middleware/validate.js';
import { projectScopeDenied, requireSessionAuth } from '../middleware/auth.js';
import {
  GitHubClient,
  GitHubError,
  analyzeRepository,
  decryptToken,
  encryptToken,
  parseRepositoryInput,
  selectFilesToRead,
  tokenEncryptionConfigured,
} from '../github/agent.js';
import logger from '../logger.js';

/**
 * Phase 6 — GitHub developer agent routes.
 * Connect/disconnect manage a stored credential, so they need a session
 * (API keys cannot manage credentials, same rule as Phase 8 key mgmt).
 * Analyze/list/download follow normal ownership + API-key scope rules.
 */

type LeanRepo = IRepository & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
type LeanAnalysis = IRepoAnalysis & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };

export const projectRepositoryRouter: Router = Router({ mergeParams: true });

function toRepositoryDTO(r: LeanRepo, hasToken: boolean) {
  return {
    id: r._id.toString(),
    projectId: r.projectId.toString(),
    owner: r.owner,
    repo: r.repo,
    htmlUrl: r.htmlUrl,
    defaultBranch: r.defaultBranch,
    branch: r.branch,
    visibility: r.visibility,
    hasToken,
    tokenEncryptionConfigured: tokenEncryptionConfigured(),
    lastAnalyzedAt: r.lastAnalyzedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function toAnalysisDTO(a: LeanAnalysis, includeDetail: boolean) {
  return {
    id: a._id.toString(),
    repositoryId: a.repositoryId.toString(),
    projectId: a.projectId.toString(),
    owner: a.owner,
    repo: a.repo,
    branch: a.branch,
    commitSha: a.commitSha,
    status: a.status,
    summary: a.summary,
    scope: a.scope,
    errorCode: a.errorCode,
    errorMessage: a.errorMessage,
    ...(includeDetail
      ? { checks: a.checks, findingMappings: a.findingMappings, proposals: a.proposals }
      : {}),
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

async function ownedProject(req: Request, res: Response) {
  const userId = (req as any).user.id;
  const project = await Project.findOne({ _id: req.params.projectId, userId }).lean();
  if (!project || projectScopeDenied(req, (project as any)._id)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Project not found' } });
    return null;
  }
  return project;
}

function sendGitHubError(res: Response, err: unknown, fallback: string) {
  if (err instanceof GitHubError) {
    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.rateLimitResetAt ? { details: { rateLimitResetAt: err.rateLimitResetAt } } : {}),
      },
    });
    return;
  }
  logger.error({ err }, fallback);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: fallback } });
}

/** GET /api/v1/projects/:projectId/repository */
projectRepositoryRouter.get('/', async (req: Request, res: Response) => {
  const project = await ownedProject(req, res);
  if (!project) return;
  const repo = await Repository.findOne({ projectId: project._id })
    .select('+tokenCiphertext')
    .lean<LeanRepo>();
  res.json({
    data: repo ? toRepositoryDTO(repo, Boolean(repo.tokenCiphertext)) : null,
    tokenEncryptionConfigured: tokenEncryptionConfigured(),
  });
});

/**
 * POST /api/v1/projects/:projectId/repository
 * Connect (or replace) the project's GitHub repository. Verifies the repo
 * (and branch, if given) against the GitHub API before storing anything.
 * Session auth only: this stores a credential.
 */
projectRepositoryRouter.post(
  '/',
  requireSessionAuth,
  validateBody(connectRepositorySchema),
  async (req: Request, res: Response) => {
    const project = await ownedProject(req, res);
    if (!project) return;

    const parsed = parseRepositoryInput(req.body.repository);
    if (!parsed) {
      res.status(422).json({
        error: {
          code: 'INVALID_REPOSITORY',
          message: 'Enter a repository as owner/name or a https://github.com/owner/name URL.',
        },
      });
      return;
    }
    const token: string | undefined = req.body.token;
    if (token && !tokenEncryptionConfigured()) {
      res.status(503).json({
        error: {
          code: 'TOKEN_STORAGE_NOT_CONFIGURED',
          message:
            'Set SITEIQ_GITHUB_TOKEN_SECRET (or SITEIQ_JWT_SECRET) in the server .env before storing a GitHub token.',
        },
      });
      return;
    }

    try {
      const client = new GitHubClient({ token: token ?? null });
      const meta = await client.getRepo(parsed.owner, parsed.repo);
      const branch = req.body.branch || meta.defaultBranch;
      await client.getBranch(meta.owner, meta.repo, branch);

      const repo = await Repository.findOneAndUpdate(
        { projectId: project._id },
        {
          $set: {
            owner: meta.owner,
            repo: meta.repo,
            htmlUrl: meta.htmlUrl,
            defaultBranch: meta.defaultBranch,
            branch,
            visibility: meta.visibility,
            // Reconnecting without a token clears any previously stored one.
            tokenCiphertext: token ? encryptToken(token) : null,
          },
        },
        { upsert: true, new: true }
      ).lean<LeanRepo>();

      logger.info(
        { projectId: String(project._id), owner: meta.owner, repo: meta.repo, hasToken: Boolean(token) },
        'repository.connected'
      );
      res.status(201).json({ data: toRepositoryDTO(repo!, Boolean(token)) });
    } catch (err) {
      sendGitHubError(res, err, 'Failed to connect repository');
    }
  }
);

/** DELETE /api/v1/projects/:projectId/repository (session auth) */
projectRepositoryRouter.delete('/', requireSessionAuth, async (req: Request, res: Response) => {
  const project = await ownedProject(req, res);
  if (!project) return;
  const deleted = await Repository.findOneAndDelete({ projectId: project._id }).lean<LeanRepo>();
  if (!deleted) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No repository connected' } });
    return;
  }
  await RepoAnalysis.deleteMany({ repositoryId: deleted._id });
  res.json({ data: { disconnected: true } });
});

/**
 * POST /api/v1/projects/:projectId/repository/analyze
 * Read-only repository analysis: tree + bounded file reads via GitHub API,
 * deterministic checks, website-finding candidate mapping (latest scan),
 * and downloadable patch proposals. Never executes repo code, never writes.
 */
projectRepositoryRouter.post(
  '/analyze',
  validateBody(analyzeRepositorySchema),
  async (req: Request, res: Response) => {
    const project = await ownedProject(req, res);
    if (!project) return;
    const repo = await Repository.findOne({ projectId: project._id })
      .select('+tokenCiphertext')
      .lean<LeanRepo>();
    if (!repo) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'No repository connected to this project' },
      });
      return;
    }
    const branch = req.body.branch || repo.branch;

    let token: string | null = null;
    if (repo.tokenCiphertext) {
      try {
        token = decryptToken(repo.tokenCiphertext);
      } catch {
        res.status(503).json({
          error: {
            code: 'TOKEN_DECRYPT_FAILED',
            message:
              'The stored GitHub token cannot be decrypted (server secret changed?). Reconnect the repository.',
          },
        });
        return;
      }
    }

    try {
      const client = new GitHubClient({ token });
      const meta = await client.getRepo(repo.owner, repo.repo);
      const { sha } = await client.getBranch(meta.owner, meta.repo, branch);
      const { entries, truncated } = await client.getTree(meta.owner, meta.repo, sha || branch);

      const files: Record<string, string> = {};
      for (const path of selectFilesToRead(entries)) {
        const content = await client.getFileContent(meta.owner, meta.repo, path, branch);
        if (content !== null) files[path] = content;
      }
      const branchProtection = await client.getBranchProtection(meta.owner, meta.repo, branch);

      // Latest completed+analyzed website scan findings for source mapping.
      const latestScan = await Scan.findOne({
        projectId: project._id,
        status: 'completed',
        analysisStatus: 'completed',
      })
        .sort({ createdAt: -1 })
        .lean();
      const websiteFindings = latestScan
        ? (await Finding.find({ scanId: latestScan._id }).lean()).map((f: any) => ({
            id: f._id.toString(),
            ruleId: f.ruleId,
            title: f.title,
            severity: f.severity,
          }))
        : [];

      const result = analyzeRepository({
        meta,
        branch,
        commitSha: sha || null,
        entries,
        treeTruncated: truncated,
        files,
        branchProtection,
        websiteFindings,
      });

      const analysis = await RepoAnalysis.create({
        repositoryId: repo._id,
        projectId: project._id,
        owner: meta.owner,
        repo: meta.repo,
        branch,
        commitSha: sha || null,
        status: 'completed',
        summary: result.summary,
        checks: result.checks,
        findingMappings: result.findingMappings,
        proposals: result.proposals,
        scope: { ...result.scope, rateLimit: client.rateLimit },
      });
      await Repository.updateOne(
        { _id: repo._id },
        { $set: { lastAnalyzedAt: new Date(), branch, defaultBranch: meta.defaultBranch, visibility: meta.visibility } }
      );

      logger.info(
        {
          projectId: String(project._id),
          owner: meta.owner,
          repo: meta.repo,
          branch,
          checksFail: result.summary.checksFail,
          proposals: result.summary.proposals,
        },
        'repository.analyzed'
      );
      res.status(201).json({ data: toAnalysisDTO(analysis as unknown as LeanAnalysis, true) });
    } catch (err) {
      sendGitHubError(res, err, 'Failed to analyze repository');
    }
  }
);

/** GET /api/v1/projects/:projectId/repository/analyses */
projectRepositoryRouter.get('/analyses', async (req: Request, res: Response) => {
  const project = await ownedProject(req, res);
  if (!project) return;
  const analyses = await RepoAnalysis.find({ projectId: project._id })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean<LeanAnalysis[]>();
  res.json({ data: analyses.map((a) => toAnalysisDTO(a, false)), total: analyses.length });
});

/** GET /api/v1/projects/:projectId/repository/analyses/:analysisId */
projectRepositoryRouter.get('/analyses/:analysisId', async (req: Request, res: Response) => {
  const project = await ownedProject(req, res);
  if (!project) return;
  const analysis = await RepoAnalysis.findOne({
    _id: req.params.analysisId,
    projectId: project._id,
  }).lean<LeanAnalysis>();
  if (!analysis) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Analysis not found' } });
    return;
  }
  res.json({ data: toAnalysisDTO(analysis, true) });
});

/** GET .../analyses/:analysisId/proposals/:proposalId/download — .patch file */
projectRepositoryRouter.get(
  '/analyses/:analysisId/proposals/:proposalId/download',
  async (req: Request, res: Response) => {
    const project = await ownedProject(req, res);
    if (!project) return;
    const analysis = await RepoAnalysis.findOne({
      _id: req.params.analysisId,
      projectId: project._id,
    }).lean<LeanAnalysis>();
    const proposal = (analysis?.proposals ?? []).find(
      (p: any) => p.id === req.params.proposalId
    ) as any;
    if (!analysis || !proposal) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Proposal not found' } });
      return;
    }
    res.setHeader('Content-Type', 'text/x-patch; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="siteiq-${proposal.id}.patch"`
    );
    res.send(proposal.diff);
  }
);
