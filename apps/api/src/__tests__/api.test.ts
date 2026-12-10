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

vi.mock('@siteiq/db', () => ({
  isDBConnected: vi.fn(() => true),
  connectDB: vi.fn(),
  disconnectDB: vi.fn(),
  User: {
    findOne: vi.fn(() => ({ lean: vi.fn(async () => mockUser) })),
    create: vi.fn(async () => mockUser),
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
    findById: vi.fn(() => ({
      lean: vi.fn(async () => null),
    })),
  },
  Page: {
    find: vi.fn(),
    countDocuments: vi.fn(),
  },
  PageObservation: {},
  Finding: {
    find: vi.fn(() => ({
      sort: vi.fn(() => ({ skip: vi.fn(() => ({ limit: vi.fn(() => ({ lean: vi.fn(async () => []) })) })) })),
      select: vi.fn(() => ({ lean: vi.fn(async () => []) })),
      lean: vi.fn(async () => []),
    })),
    countDocuments: vi.fn(async () => 0),
    findById: vi.fn(async () => null),
  },
}));

import { createApp } from '../app.js';

describe('SiteIQ API routes', () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /health returns ok when DB connected', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('connected');
    expect(res.body.queue).toBe('bullmq');
  });

  it('GET /openapi.json returns OpenAPI 3.1 spec', async () => {
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body.paths['/api/v1/projects']).toBeDefined();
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

  it('GET /unknown returns 404 JSON envelope', async () => {
    const res = await request(app).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
