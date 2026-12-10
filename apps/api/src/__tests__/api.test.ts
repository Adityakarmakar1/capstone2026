import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const mockUser = { _id: { toString: () => 'user-1' }, email: 'dev@siteiq.local' };
const mockProjectDoc = {
  _id: { toString: () => 'proj-1' },
  userId: { toString: () => 'user-1' },
  name: 'Test Project',
  rootUrl: 'https://1.1.1.1',
  lastScanId: null,
  lastScanStatus: null,
  lastScanAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const BASELINE_ID = '111111111111111111111111';
const TARGET_ID = '222222222222222222222222';
const OTHER_PROJECT_SCAN_ID = '333333333333333333333333';
const CANCELED_SCAN_ID = '444444444444444444444444';
const COMPARISON_ID = '555555555555555555555555';
const FINDING_ID = '666666666666666666666666';
let storedAiRuns: Record<string, unknown>[] = [];

function mockScan(id: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => id },
    projectId: { toString: () => 'proj-1' },
    targetUrl: 'https://1.1.1.1',
    status: 'completed',
    analysisStatus: 'completed',
    scannerVersion: '0.1.0',
    analyzerVersion: '0.3.0',
    scores: { overall: 80, byCategory: { seo: 70 }, countsBySeverity: {}, totalFindings: 1 },
    config: { maxPages: 25, assessmentMode: 'external' },
    stats: { pagesCrawled: 5, pagesFailed: 0, pagesSkipped: 0, terminatedBy: null },
    finishedAt: new Date('2026-01-02T00:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

const mockScans: Record<string, unknown> = {
  [BASELINE_ID]: mockScan(BASELINE_ID),
  [TARGET_ID]: mockScan(TARGET_ID, {
    scores: { overall: 90, byCategory: { seo: 90 }, countsBySeverity: {}, totalFindings: 0 },
  }),
  [OTHER_PROJECT_SCAN_ID]: mockScan(OTHER_PROJECT_SCAN_ID, {
    projectId: { toString: () => 'proj-2' },
  }),
  [CANCELED_SCAN_ID]: mockScan(CANCELED_SCAN_ID, { status: 'canceled' }),
};

const mockFinding = {
  fingerprint: 'fp-1',
  ruleId: 'seo.title.missing',
  category: 'seo',
  severity: 'high',
  title: 'Missing title',
  status: 'open',
  affectedCount: 1,
  affectedPages: [{ pageId: 'p1', url: 'https://1.1.1.1/' }],
  evidence: {},
};

let storedComparison: Record<string, unknown> | null = null;

vi.mock('@siteiq/db', () => ({
  isDBConnected: vi.fn(() => true),
  connectDB: vi.fn(),
  disconnectDB: vi.fn(),
  User: {
    findOne: vi.fn(() => ({ lean: vi.fn(async () => mockUser) })),
    findById: vi.fn(() => ({ lean: vi.fn(async () => mockUser) })),
    create: vi.fn(async () => mockUser),
    countDocuments: vi.fn(async () => 0),
    findOneAndUpdate: vi.fn(() => ({ lean: vi.fn(async () => mockUser) })),
  },
  ApiKey: {
    findOne: vi.fn(() => ({ lean: vi.fn(async () => null) })),
    find: vi.fn(() => ({ sort: vi.fn(() => ({ lean: vi.fn(async () => []) })) })),
    create: vi.fn(),
    findOneAndUpdate: vi.fn(() => ({ lean: vi.fn(async () => null) })),
    updateOne: vi.fn(async () => ({})),
  },
  Project: {
    find: vi.fn(() => ({
      sort: vi.fn(() => ({ lean: vi.fn(async () => [mockProjectDoc]) })),
    })),
    findOne: vi.fn(() => ({ lean: vi.fn(async () => mockProjectDoc) })),
    create: vi.fn(async () => mockProjectDoc),
    findByIdAndUpdate: vi.fn(async () => mockProjectDoc),
  },
  Scan: {
    create: vi.fn(async () => ({
      _id: { toString: () => 'scan-1' },
      projectId: 'proj-1',
      targetUrl: 'https://1.1.1.1',
      status: 'queued',
    })),
    findById: vi.fn((id: unknown) => ({
      lean: vi.fn(async () => mockScans[String(id)] ?? null),
    })),
    findOne: vi.fn(() => ({ lean: vi.fn(async () => null) })),
  },
  Page: {
    find: vi.fn(),
    countDocuments: vi.fn(),
  },
  PageObservation: {},
  Finding: {
    find: vi.fn((filter: any) => ({
      sort: vi.fn(() => ({ skip: vi.fn(() => ({ limit: vi.fn(() => ({ lean: vi.fn(async () => []) })) })) })),
      select: vi.fn(() => ({ lean: vi.fn(async () => []) })),
      lean: vi.fn(async () =>
        String(filter?.scanId) === BASELINE_ID ? [mockFinding] : []
      ),
    })),
    countDocuments: vi.fn(async () => 0),
    findById: vi.fn((id: unknown) => ({
      lean: vi.fn(async () =>
        String(id) === FINDING_ID
          ? {
              ...mockFinding,
              _id: { toString: () => FINDING_ID },
              scanId: { toString: () => BASELINE_ID },
              projectId: { toString: () => 'proj-1' },
              description: 'No title element.',
              confidence: 1,
              confidenceClass: 'confirmed_observation',
              fix: { summary: 'Add a title.' },
              analyzerVersion: '0.3.0',
            }
          : null
      ),
    })),
  },
  AIRun: {
    create: vi.fn(async (doc: Record<string, unknown>) => {
      const run = {
        ...doc,
        _id: { toString: () => 'airun-1' },
        findingId: { toString: () => FINDING_ID },
        scanId: { toString: () => BASELINE_ID },
        projectId: { toString: () => 'proj-1' },
        createdAt: new Date('2026-01-04T00:00:00.000Z'),
      };
      storedAiRuns.push(run);
      return run;
    }),
    findOne: vi.fn((filter: any) => ({
      sort: vi.fn(() => ({
        lean: vi.fn(async () =>
          storedAiRuns.find(
            (r: any) =>
              r.status === filter.status &&
              (!filter.inputHash || r.inputHash === filter.inputHash) &&
              (!filter.model || r.model === filter.model)
          ) ?? null
        ),
      })),
    })),
    find: vi.fn(() => ({
      sort: vi.fn(() => ({ limit: vi.fn(() => ({ lean: vi.fn(async () => storedAiRuns) })) })),
    })),
  },
  Comparison: {
    create: vi.fn(async (doc: Record<string, unknown>) => {
      storedComparison = {
        ...doc,
        _id: { toString: () => COMPARISON_ID },
        projectId: { toString: () => 'proj-1' },
        baselineScanId: { toString: () => BASELINE_ID },
        targetScanId: { toString: () => TARGET_ID },
        createdAt: new Date('2026-01-03T00:00:00.000Z'),
        updatedAt: new Date('2026-01-03T00:00:00.000Z'),
      };
      return storedComparison;
    }),
    find: vi.fn(() => ({
      sort: vi.fn(() => ({
        limit: vi.fn(() => ({
          lean: vi.fn(async () => (storedComparison ? [storedComparison] : [])),
        })),
      })),
    })),
    findById: vi.fn((id: unknown) => ({
      lean: vi.fn(async () => (String(id) === COMPARISON_ID ? storedComparison : null)),
    })),
  },
}));

import { createApp } from '../app.js';

describe('SiteIQ API routes', () => {
  const app = createApp();

  beforeEach(() => {
    process.env.SITEIQ_DEV_AUTH = '1'; // legacy suite exercises routes via explicit dev auth
    vi.clearAllMocks();
    storedAiRuns = [];
    delete process.env.SITEIQ_AI_API_KEY;
  });

  it('GET /health is degraded (503) when the queue was never initialized', async () => {
    // Honest readiness: DB mock is connected, but no BullMQ queue exists in
    // this test app, so scans could not run — health must not claim ok.
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    expect(res.body.db).toBe('connected');
    expect(res.body.queue).toBe('not_initialized');
    expect(res.body.queueDriver).toBe('bullmq');
  });

  it('sets security headers and echoes a request id', async () => {
    const res = await request(app).get('/health').set('x-request-id', 'test-req-123');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-request-id']).toBe('test-req-123');
  });

  it('rejects oversized JSON bodies with 413', async () => {
    const res = await request(app)
      .post('/api/v1/projects')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ name: 'x'.repeat(2 * 1024 * 1024) }));
    expect(res.status).toBe(413);
  });

  it('GET /openapi.json returns OpenAPI 3.1 spec', async () => {
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body.paths['/api/v1/projects']).toBeDefined();
    expect(res.body.paths['/api/v1/projects/{projectId}/comparisons']).toBeDefined();
  });

  it('GET /api/v1/projects lists projects', async () => {
    const res = await request(app).get('/api/v1/projects');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.data[0].id).toBe('proj-1');
  });

  it('POST /api/v1/projects validates request body', async () => {
    const res = await request(app)
      .post('/api/v1/projects')
      .send({ name: '', rootUrl: 'not-a-url' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('POST /api/v1/projects blocks SSRF loopback and metadata URLs', async () => {
    const loopback = await request(app)
      .post('/api/v1/projects')
      .send({ name: 'Local', rootUrl: 'http://127.0.0.1:8080' });
    expect(loopback.status).toBe(422);
    expect(loopback.body.error.code).toBe('SSRF_BLOCKED');

    const metadata = await request(app)
      .post('/api/v1/projects')
      .send({ name: 'Meta', rootUrl: 'http://169.254.169.254/latest/meta-data/' });
    expect(metadata.status).toBe(422);
    expect(metadata.body.error.code).toBe('SSRF_BLOCKED');
  });

  it('POST /api/v1/projects creates project for valid public IP', async () => {
    const res = await request(app)
      .post('/api/v1/projects')
      .send({ name: 'Test Project', rootUrl: 'https://1.1.1.1' });
    expect(res.status).toBe(201);
    expect(res.body.data.id).toBe('proj-1');
  });

  it('POST /api/v1/projects/:id/scans rejects unsupported assessmentMode', async () => {
    const res = await request(app)
      .post('/api/v1/projects/proj-1/scans')
      .send({ config: { assessmentMode: 'authenticated' } });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOT_AVAILABLE');
  });

  it('GET /api/v1/rules returns registered analyzer rules', async () => {
    const res = await request(app).get('/api/v1/rules');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.total).toBeGreaterThan(15);
  });

  it('POST comparison creates a persisted before/after result', async () => {
    const res = await request(app)
      .post('/api/v1/projects/proj-1/comparisons')
      .send({ baselineScanId: BASELINE_ID, targetScanId: TARGET_ID });
    expect(res.status).toBe(201);
    expect(res.body.data.id).toBe(COMPARISON_ID);
    expect(res.body.data.verdict).toBe('improved');
    expect(res.body.data.summary.resolved.total).toBe(1);
    expect(res.body.data.groups.resolved[0].ruleId).toBe('seo.title.missing');
    expect(res.body.data.scoreDeltas.overall).toBe(10);
    expect(res.body.data.warnings).toEqual([]);
  });

  it('POST comparison rejects scans from another project', async () => {
    const res = await request(app)
      .post('/api/v1/projects/proj-1/comparisons')
      .send({ baselineScanId: BASELINE_ID, targetScanId: OTHER_PROJECT_SCAN_ID });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('COMPARISON_NOT_COMPARABLE');
  });

  it('POST comparison rejects non-completed scans', async () => {
    const res = await request(app)
      .post('/api/v1/projects/proj-1/comparisons')
      .send({ baselineScanId: BASELINE_ID, targetScanId: CANCELED_SCAN_ID });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/not 'completed'/);
  });

  it('POST comparison validates ids and distinct scans', async () => {
    const same = await request(app)
      .post('/api/v1/projects/proj-1/comparisons')
      .send({ baselineScanId: BASELINE_ID, targetScanId: BASELINE_ID });
    expect(same.status).toBe(400);
    const bad = await request(app)
      .post('/api/v1/projects/proj-1/comparisons')
      .send({ baselineScanId: 'nope', targetScanId: TARGET_ID });
    expect(bad.status).toBe(400);
  });

  it('GET comparisons lists history and GET one returns groups', async () => {
    await request(app)
      .post('/api/v1/projects/proj-1/comparisons')
      .send({ baselineScanId: BASELINE_ID, targetScanId: TARGET_ID });
    const list = await request(app).get('/api/v1/projects/proj-1/comparisons');
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    expect(list.body.data[0].groups).toBeUndefined();

    const one = await request(app).get(`/api/v1/comparisons/${COMPARISON_ID}`);
    expect(one.status).toBe(200);
    expect(one.body.data.groups.resolved).toHaveLength(1);
  });

  it('GET /api/v1/ai/status reports not configured without a key', async () => {
    const res = await request(app).get('/api/v1/ai/status');
    expect(res.status).toBe(200);
    expect(res.body.data.configured).toBe(false);
    expect(res.body.data.requiredEnv).toContain('SITEIQ_AI_API_KEY');
  });

  it('POST explain returns 503 AI_NOT_CONFIGURED and traces the run', async () => {
    const res = await request(app).post(`/api/v1/findings/${FINDING_ID}/explain`).send({});
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_NOT_CONFIGURED');
    expect(res.body.data.status).toBe('not_configured');
    expect(res.body.data.explanation).toBeNull();
  });

  it('GET explanation returns null + status when none stored', async () => {
    const res = await request(app).get(`/api/v1/findings/${FINDING_ID}/explanation`);
    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
    expect(res.body.ai.configured).toBe(false);
  });

  it('POST explain returns cached explanation without calling provider', async () => {
    process.env.SITEIQ_AI_API_KEY = 'test-key-not-real';
    try {
      // First call would hit the real provider; instead seed the cache by
      // computing the same evidence hash the route will compute.
      const { buildEvidencePack, evidenceHash, getAiConfig, PROMPT_VERSION } =
        await import('../ai/explain.js');
      const { registry } = await import('@siteiq/analyzers');
      const findingDoc: any = {
        ...mockFinding,
        description: 'No title element.',
        confidence: 1,
        confidenceClass: 'confirmed_observation',
        fix: { summary: 'Add a title.' },
        analyzerVersion: '0.3.0',
      };
      const pack = buildEvidencePack(
        findingDoc,
        registry.getRule(findingDoc.ruleId)?.metadata ?? null
      );
      storedAiRuns.push({
        _id: { toString: () => 'airun-cached' },
        findingId: { toString: () => FINDING_ID },
        scanId: { toString: () => BASELINE_ID },
        projectId: { toString: () => 'proj-1' },
        provider: 'groq',
        model: getAiConfig().model,
        promptVersion: PROMPT_VERSION,
        inputHash: evidenceHash(pack),
        evidenceRefs: pack.evidenceRefs,
        status: 'success',
        output: {
          summary: 'Cached summary',
          whyItMatters: 'w',
          howToFix: ['fix'],
          evidenceRefs: ['finding.title'],
          caveats: [],
        },
        usage: null,
        latencyMs: 1,
        errorMessage: null,
        createdAt: new Date('2026-01-04T00:00:00.000Z'),
      });
      const res = await request(app).post(`/api/v1/findings/${FINDING_ID}/explain`).send({});
      expect(res.status).toBe(200);
      expect(res.body.data.cached).toBe(true);
      expect(res.body.data.explanation.summary).toBe('Cached summary');
    } finally {
      delete process.env.SITEIQ_AI_API_KEY;
    }
  });

  it('GET /unknown returns 404 JSON envelope', async () => {
    const res = await request(app).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
