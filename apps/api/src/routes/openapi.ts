import { Router, type Request, type Response } from 'express';

const router: Router = Router();

/**
 * GET /openapi.json
 * Returns the OpenAPI 3.1 specification generated from Zod schemas.
 * Full @asteasolutions/zod-to-openapi integration is a Phase 1 polish step;
 * this returns a hand-authored spec that mirrors all live endpoints.
 */
router.get('/', (_req: Request, res: Response) => {
  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'SiteIQ API',
      version: process.env.SCANNER_VERSION || '0.1.0',
      description: 'Scan. Understand. Fix. Validate.',
    },
    servers: [{ url: `http://localhost:${process.env.PORT || 4000}` }],
    paths: {
      '/health': {
        get: {
          summary: 'Health check',
          operationId: 'getHealth',
          responses: {
            '200': { description: 'Healthy' },
            '503': { description: 'Degraded' },
          },
        },
      },
      '/api/v1/auth/register': {
        post: {
          summary: 'Register (first registration adopts seeded dev-user data)',
          operationId: 'register',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string', format: 'email' }, password: { type: 'string', minLength: 8 } } } } } },
          responses: { '201': { description: 'Session token + user' }, '409': { description: 'Email already registered' } },
        },
      },
      '/api/v1/auth/login': {
        post: {
          summary: 'Log in with email + password',
          operationId: 'login',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string', format: 'email' }, password: { type: 'string' } } } } } },
          responses: { '200': { description: 'Session token + user' }, '401': { description: 'Invalid email or password' } },
        },
      },
      '/api/v1/auth/me': {
        get: {
          summary: 'Current authenticated user',
          operationId: 'getMe',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          responses: { '200': { description: 'Current user' }, '401': { description: 'Unauthenticated' } },
        },
      },
      '/api/v1/api-keys': {
        get: {
          summary: 'List API keys (metadata only; session auth)',
          operationId: 'listApiKeys',
          security: [{ bearerJwt: [] }],
          responses: { '200': { description: 'API key metadata list' } },
        },
        post: {
          summary: 'Create API key (raw key shown once; session auth)',
          operationId: 'createApiKey',
          security: [{ bearerJwt: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, scopes: { type: 'array', items: { type: 'string', enum: ['read', 'write'] } }, projectId: { type: ['string', 'null'] } } } } } },
          responses: { '201': { description: 'Key metadata + raw key (once)' }, '404': { description: 'Project not found' } },
        },
      },
      '/api/v1/api-keys/{id}': {
        delete: {
          summary: 'Revoke API key (session auth)',
          operationId: 'revokeApiKey',
          security: [{ bearerJwt: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Revoked key metadata' }, '404': { description: 'Not found or already revoked' } },
        },
      },
      '/api/v1/projects': {
        get: {
          summary: 'List projects',
          operationId: 'listProjects',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          responses: { '200': { description: 'List of projects' } },
        },
        post: {
          summary: 'Create project',
          operationId: 'createProject',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'rootUrl'],
                  properties: {
                    name: { type: 'string', maxLength: 200 },
                    rootUrl: { type: 'string', format: 'uri' },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Project created' }, '422': { description: 'SSRF blocked' } },
        },
      },
      '/api/v1/projects/{projectId}/scans': {
        post: {
          summary: 'Start a scan',
          operationId: 'createScan',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string', maxLength: 128 }, description: 'Safe-retry key: same key + same body replays the original scan' }],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    targetUrl: { type: 'string', format: 'uri' },
                    config: {
                      type: 'object',
                      properties: {
                        maxPages: { type: 'integer', minimum: 1, maximum: 100 },
                        navigationTimeoutMs: { type: 'integer' },
                        totalTimeoutMs: { type: 'integer' },
                        concurrency: { type: 'integer', minimum: 1, maximum: 4 },
                        queryStringPolicy: { type: 'string', enum: ['sorted_capped', 'strip', 'keep'] },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '202': { description: 'Scan queued, returns scanId' },
            '422': { description: 'SSRF blocked or invalid URL' },
          },
        },
      },
      '/api/v1/scans/{id}': {
        get: {
          summary: 'Get scan status',
          operationId: 'getScan',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Scan details' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/scans/{id}/cancel': {
        post: {
          summary: 'Request scan cancellation',
          operationId: 'cancelScan',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Cancel requested' }, '409': { description: 'Already terminal' } },
        },
      },
      '/api/v1/scans/{id}/pages': {
        get: {
          summary: 'List crawled pages',
          operationId: 'getScanPages',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } },
            { name: 'status', in: 'query', schema: { type: 'string', enum: ['ok', 'error', 'skipped'] } },
            { name: 'search', in: 'query', schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Paginated pages list' } },
        },
      },
      '/api/v1/scans/{id}/analyze': {
        post: {
          summary: 'Run or re-run analyzers on stored scan observations',
          operationId: 'analyzeScan',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '202': { description: 'Analysis queued' },
            '409': { description: 'Scan not ready' },
          },
        },
      },
      '/api/v1/scans/{id}/findings': {
        get: {
          summary: 'List aggregated findings for a scan',
          operationId: 'getScanFindings',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'severity', in: 'query', schema: { type: 'string' } },
            { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'fixed', 'ignored'] } },
            { name: 'search', in: 'query', schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Paginated findings + score summary' } },
        },
      },
      '/api/v1/findings/{id}': {
        patch: {
          summary: 'Update finding status (open, fixed, ignored)',
          operationId: 'updateFinding',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Finding updated and scores recalculated' } },
        },
      },
      '/api/v1/projects/{projectId}/comparisons': {
        get: {
          summary: 'List before/after comparisons for a project (summaries)',
          operationId: 'listComparisons',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Comparison history, newest first' }, '404': { description: 'Project not found' } },
        },
        post: {
          summary: 'Compare two completed scans by finding fingerprint (Phase 7)',
          operationId: 'createComparison',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['baselineScanId', 'targetScanId'],
                  properties: {
                    baselineScanId: { type: 'string', description: 'Earlier (before) scan id' },
                    targetScanId: { type: 'string', description: 'Later (after) scan id' },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Comparison with verdict, score deltas, warnings and grouped findings' },
            '404': { description: 'Project or scan not found' },
            '422': { description: 'Scans not comparable (different project, not completed, analysis unfinished)' },
          },
        },
      },
      '/api/v1/comparisons/{id}': {
        get: {
          summary: 'Get one comparison with grouped findings',
          operationId: 'getComparison',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Comparison detail' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/ai/status': {
        get: {
          summary: 'AI explanation configuration status (Phase 4)',
          operationId: 'getAiStatus',
          responses: { '200': { description: 'Configured or not, provider/model names only' } },
        },
      },
      '/api/v1/findings/{id}/explain': {
        post: {
          summary: 'Generate evidence-only AI explanation for a finding (Phase 4)',
          operationId: 'explainFinding',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { forceRefresh: { type: 'boolean', default: false } },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Cached explanation' },
            '201': { description: 'New schema-validated explanation + AIRun trace' },
            '404': { description: 'Finding not found' },
            '502': { description: 'AI provider error or invalid output' },
            '503': { description: 'AI not configured (SITEIQ_AI_API_KEY unset)' },
          },
        },
      },
      '/api/v1/findings/{id}/explanation': {
        get: {
          summary: 'Latest stored AI explanation for a finding',
          operationId: 'getFindingExplanation',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Explanation or null, plus AI status' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/findings/{id}/ai-runs': {
        get: {
          summary: 'AI run trace history for a finding',
          operationId: 'listFindingAiRuns',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'AIRun traces, newest first' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/scans/{id}/ai-runs': {
        get: {
          summary: 'AI run trace history for a scan',
          operationId: 'listScanAiRuns',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'AIRun traces, newest first' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/projects/{projectId}/repository': {
        get: {
          summary: 'Connected GitHub repository for a project (Phase 6; token never returned)',
          operationId: 'getRepository',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Repository metadata or null' }, '404': { description: 'Project not found' } },
        },
        post: {
          summary: 'Connect a GitHub repository (session auth; optional token stored encrypted)',
          operationId: 'connectRepository',
          security: [{ bearerJwt: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['repository'], properties: { repository: { type: 'string', description: 'owner/name or github.com URL' }, branch: { type: 'string' }, token: { type: 'string', description: 'Optional GitHub token; stored AES-GCM encrypted, never returned' } } } } } },
          responses: { '201': { description: 'Connected repository metadata' }, '404': { description: 'Repository not found or private without access' }, '422': { description: 'Invalid repository input' }, '429': { description: 'GitHub rate limited (reset time in details)' }, '503': { description: 'Token storage not configured' } },
        },
        delete: {
          summary: 'Disconnect repository and delete its analyses (session auth)',
          operationId: 'disconnectRepository',
          security: [{ bearerJwt: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Disconnected' }, '404': { description: 'No repository connected' } },
        },
      },
      '/api/v1/projects/{projectId}/repository/analyze': {
        post: {
          summary: 'Run read-only repository analysis: checks, finding mapping, patch proposals (Phase 6)',
          operationId: 'analyzeRepository',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { branch: { type: 'string' } } } } } },
          responses: { '201': { description: 'Analysis with checks, mappings, proposals, scope' }, '404': { description: 'Project/repository/branch not found' }, '429': { description: 'GitHub rate limited' } },
        },
      },
      '/api/v1/projects/{projectId}/repository/analyses': {
        get: {
          summary: 'List repository analyses for a project (summaries)',
          operationId: 'listRepoAnalyses',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Analysis history, newest first' } },
        },
      },
      '/api/v1/projects/{projectId}/repository/analyses/{analysisId}': {
        get: {
          summary: 'Get one repository analysis with checks/mappings/proposals',
          operationId: 'getRepoAnalysis',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'analysisId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Analysis detail' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/projects/{projectId}/repository/analyses/{analysisId}/proposals/{proposalId}/download': {
        get: {
          summary: 'Download a patch proposal as a .patch file (never auto-applied; no PR creation)',
          operationId: 'downloadRepoProposal',
          security: [{ bearerJwt: [] }, { apiKey: [] }],
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'analysisId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'proposalId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Unified diff (text/x-patch)' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/rules': {
        get: {
          summary: 'List registered analyzer rules',
          operationId: 'listRules',
          responses: { '200': { description: 'Rule metadata list' } },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerJwt: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Session token from POST /api/v1/auth/login' },
        apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'siq_live_... key with read/write scopes, optionally project-scoped (also accepted as Bearer)' },
      },
    },
  };

  res.json(spec);
});

export default router;
