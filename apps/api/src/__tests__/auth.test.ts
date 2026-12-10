import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

// In-memory DB mock following the existing mock-DB test pattern.
type Doc = Record<string, any>;
let users: Doc[] = [];
let apiKeys: Doc[] = [];
let projects: Doc[] = [];
let scans: Doc[] = [];
let seq = 0;
const oid = (prefix: string) => {
  const id = `${prefix}-${++seq}`;
  return { toString: () => id };
};
const leanOf = (doc: Doc | null) => ({
  lean: vi.fn(async () => doc),
  select: vi.fn(() => ({ lean: vi.fn(async () => doc) })),
});
const matchUser = (filter: Doc) =>
  users.find((u) =>
    (filter.email === undefined || u.email === filter.email) &&
    (filter._id === undefined || String(u._id) === String(filter._id)) &&
    (filter.passwordHash === undefined || (u.passwordHash ?? null) === filter.passwordHash)
  ) ?? null;

vi.mock('@siteiq/db', () => ({
  isDBConnected: vi.fn(() => true),
  connectDB: vi.fn(),
  disconnectDB: vi.fn(),
  User: {
    findOne: vi.fn((filter: Doc) => leanOf(matchUser(filter))),
    findById: vi.fn((id: unknown) => leanOf(users.find((u) => String(u._id) === String(id)) ?? null)),
    create: vi.fn(async (doc: Doc) => {
      const user = { _id: oid('user'), passwordHash: null, createdAt: new Date(), updatedAt: new Date(), ...doc };
      users.push(user);
      return user;
    }),
    countDocuments: vi.fn(async () => users.filter((u) => u.passwordHash).length),
    findOneAndUpdate: vi.fn((filter: Doc, update: Doc) => {
      const user = matchUser(filter);
      if (user) Object.assign(user, update.$set);
      return leanOf(user);
    }),
  },
  ApiKey: {
    findOne: vi.fn((filter: Doc) => leanOf(apiKeys.find((k) => k.keyHash === filter.keyHash) ?? null)),
    find: vi.fn((filter: Doc) => ({
      sort: vi.fn(() => ({ lean: vi.fn(async () => apiKeys.filter((k) => String(k.userId) === String(filter.userId))) })),
    })),
    create: vi.fn(async (doc: Doc) => {
      const key = { _id: oid('key'), lastUsedAt: null, revokedAt: null, createdAt: new Date(), updatedAt: new Date(), ...doc };
      apiKeys.push(key);
      return key;
    }),
    findOneAndUpdate: vi.fn((filter: Doc, update: Doc) => {
      const key = apiKeys.find((k) =>
        String(k._id) === String(filter._id) &&
        String(k.userId) === String(filter.userId) &&
        (filter.revokedAt === undefined || (k.revokedAt ?? null) === filter.revokedAt)
      ) ?? null;
      if (key) Object.assign(key, update.$set);
      return leanOf(key);
    }),
    updateOne: vi.fn(async (filter: Doc, update: Doc) => {
      const key = apiKeys.find((k) => String(k._id) === String(filter._id));
      if (key) Object.assign(key, update.$set);
      return {};
    }),
  },
  Project: {
    find: vi.fn((filter: Doc) => ({
      sort: vi.fn(() => ({
        lean: vi.fn(async () => projects.filter((p) =>
          String(p.userId) === String(filter.userId) &&
          (filter._id === undefined || String(p._id) === String(filter._id))
        )),
      })),
    })),
    findOne: vi.fn((filter: Doc) => leanOf(
      projects.find((p) => String(p._id) === String(filter._id) && String(p.userId) === String(filter.userId)) ?? null
    )),
    create: vi.fn(async (doc: Doc) => {
      const project = {
        _id: oid('proj'), lastScanId: null, lastScanStatus: null, lastScanAt: null,
        createdAt: new Date(), updatedAt: new Date(), ...doc,
      };
      projects.push(project);
      return project;
    }),
    findByIdAndUpdate: vi.fn(async () => null),
  },
  Scan: {
    create: vi.fn(async (doc: Doc) => {
      const scan = { _id: oid('scan'), createdAt: new Date(), updatedAt: new Date(), ...doc };
      scans.push(scan);
      return scan;
    }),
    findOne: vi.fn((filter: Doc) => leanOf(
      scans.find((s) => String(s.projectId) === String(filter.projectId) && s.idempotencyKey === filter.idempotencyKey) ?? null
    )),
    findById: vi.fn(() => leanOf(null)),
  },
  Page: { find: vi.fn(), countDocuments: vi.fn() },
  PageObservation: {},
  Finding: { find: vi.fn(), countDocuments: vi.fn(), findById: vi.fn(() => leanOf(null)) },
  Comparison: { create: vi.fn(), find: vi.fn(), findById: vi.fn(() => leanOf(null)) },
  AIRun: { create: vi.fn(), findOne: vi.fn(), find: vi.fn() },
}));

import { createApp } from '../app.js';
import { hashPassword, verifyPassword, signJwt, verifyJwt, generateApiKey, hashApiKey } from '../auth/crypto.js';

const app = createApp();

function seedDevUserWithProject() {
  const dev = { _id: oid('user'), email: 'dev@siteiq.local', passwordHash: null, createdAt: new Date(), updatedAt: new Date() };
  users.push(dev);
  projects.push({
    _id: oid('proj'), userId: dev._id, name: 'Legacy Project', rootUrl: 'https://1.1.1.1',
    lastScanId: null, lastScanStatus: null, lastScanAt: null, createdAt: new Date(), updatedAt: new Date(),
  });
  return dev;
}

async function register(email: string, password = 'correct-horse-1') {
  return request(app).post('/api/v1/auth/register').send({ email, password });
}

describe('auth crypto', () => {
  it('hashes and verifies passwords, rejects wrong ones', async () => {
    const hash = await hashPassword('correct-horse-1');
    expect(hash).toMatch(/^scrypt\$/);
    expect(hash).not.toContain('correct-horse-1');
    expect(await verifyPassword('correct-horse-1', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('correct-horse-1', null)).toBe(false);
  });

  it('signs/verifies JWTs and rejects tampering and expiry', () => {
    const token = signJwt({ id: 'user-1', email: 'a@example.com' });
    expect(verifyJwt(token)?.sub).toBe('user-1');
    const [h, p, s] = token.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ sub: 'admin', email: 'a@example.com', iat: 1, exp: 9999999999 })).toString('base64url');
    expect(verifyJwt(`${h}.${forgedPayload}.${s}`)).toBeNull();
    expect(verifyJwt(`${h}.${p}.${s.slice(0, -2)}aa`)).toBeNull();
    expect(verifyJwt(signJwt({ id: 'user-1', email: 'a@example.com' }, -10))).toBeNull();
    expect(verifyJwt('not-a-jwt')).toBeNull();
  });

  it('generates siq_live keys stored only as hashes', () => {
    const { rawKey, prefix, keyHash } = generateApiKey();
    expect(rawKey).toMatch(/^siq_live_/);
    expect(rawKey.startsWith(prefix)).toBe(true);
    expect(keyHash).toBe(hashApiKey(rawKey));
    expect(keyHash).not.toContain(rawKey);
  });
});

describe('Phase 8 auth + API keys', () => {
  beforeEach(() => {
    users = []; apiKeys = []; projects = []; scans = [];
    delete process.env.SITEIQ_DEV_AUTH;
    process.env.SITEIQ_JWT_SECRET = 'test-secret-at-least-16-chars';
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/v1/projects');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    const bad = await request(app).get('/api/v1/projects').set('Authorization', 'Bearer garbage');
    expect(bad.status).toBe(401);
  });

  it('registers, logs in, rejects duplicates and wrong passwords generically', async () => {
    const reg = await register('Aditya@Example.com');
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.email).toBe('aditya@example.com');
    expect(reg.body.data.claimedDevData).toBe(false);

    const dup = await register('aditya@example.com');
    expect(dup.status).toBe(409);

    const short = await register('b@example.com', 'short');
    expect(short.status).toBe(400);

    const wrong = await request(app).post('/api/v1/auth/login')
      .send({ email: 'aditya@example.com', password: 'wrong-password' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.message).toBe('Invalid email or password');

    const unknown = await request(app).post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: 'wrong-password' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);

    const login = await request(app).post('/api/v1/auth/login')
      .send({ email: 'aditya@example.com', password: 'correct-horse-1' });
    expect(login.status).toBe(200);
    const me = await request(app).get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.data.token}`);
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe('aditya@example.com');
  });

  it('first registration adopts seeded dev-user data; later users do not', async () => {
    seedDevUserWithProject();
    const reg = await register('owner@example.com');
    expect(reg.status).toBe(201);
    expect(reg.body.data.claimedDevData).toBe(true);
    const list = await request(app).get('/api/v1/projects')
      .set('Authorization', `Bearer ${reg.body.data.token}`);
    expect(list.body.total).toBe(1);
    expect(list.body.data[0].name).toBe('Legacy Project');

    const second = await register('other@example.com');
    expect(second.body.data.claimedDevData).toBe(false);
    const otherList = await request(app).get('/api/v1/projects')
      .set('Authorization', `Bearer ${second.body.data.token}`);
    expect(otherList.body.total).toBe(0);
    // Cross-user isolation: other user cannot read the adopted project.
    const stolen = await request(app).get(`/api/v1/projects/${list.body.data[0].id}`)
      .set('Authorization', `Bearer ${second.body.data.token}`);
    expect(stolen.status).toBe(404);
  });

  it('registering with DEV_USER_EMAIL claims the dev account', async () => {
    seedDevUserWithProject();
    const reg = await register('dev@siteiq.local');
    expect(reg.status).toBe(201);
    expect(reg.body.data.claimedDevData).toBe(true);
    const login = await request(app).post('/api/v1/auth/login')
      .send({ email: 'dev@siteiq.local', password: 'correct-horse-1' });
    expect(login.status).toBe(200);
  });

  it('API keys: create once, scope enforcement, project scope, revoke', async () => {
    seedDevUserWithProject();
    const reg = await register('owner@example.com');
    const token = reg.body.data.token;
    const projectId = projects[0]._id.toString();

    const readKey = await request(app).post('/api/v1/api-keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'ci-read', scopes: ['read'] });
    expect(readKey.status).toBe(201);
    expect(readKey.body.data.key).toMatch(/^siq_live_/);
    expect(readKey.body.data.keyHash).toBeUndefined();
    const rawRead = readKey.body.data.key;

    const list = await request(app).get('/api/v1/projects').set('X-API-Key', rawRead);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);

    const mutate = await request(app).post('/api/v1/projects')
      .set('X-API-Key', rawRead)
      .send({ name: 'Nope', rootUrl: 'https://1.1.1.1' });
    expect(mutate.status).toBe(403);
    expect(mutate.body.error.code).toBe('INSUFFICIENT_SCOPE');

    // Keys cannot manage keys.
    const manage = await request(app).get('/api/v1/api-keys').set('X-API-Key', rawRead);
    expect(manage.status).toBe(403);

    // Listing shows metadata only.
    const keys = await request(app).get('/api/v1/api-keys').set('Authorization', `Bearer ${token}`);
    expect(keys.body.total).toBe(1);
    expect(JSON.stringify(keys.body)).not.toContain(rawRead);

    // Project-scoped write key cannot touch another project.
    const other = await request(app).post('/api/v1/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Second', rootUrl: 'https://1.1.1.1' });
    const scoped = await request(app).post('/api/v1/api-keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'scoped', scopes: ['read', 'write'], projectId });
    const denied = await request(app).get(`/api/v1/projects/${other.body.data.id}`)
      .set('X-API-Key', scoped.body.data.key);
    expect(denied.status).toBe(404);
    const scopedList = await request(app).get('/api/v1/projects').set('X-API-Key', scoped.body.data.key);
    expect(scopedList.body.total).toBe(1);

    // Revoke → key stops working; lastUsedAt was tracked.
    const revoke = await request(app).delete(`/api/v1/api-keys/${readKey.body.data.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(revoke.status).toBe(200);
    expect(revoke.body.data.revokedAt).toBeTruthy();
    expect(revoke.body.data.lastUsedAt).toBeTruthy();
    const after = await request(app).get('/api/v1/projects').set('X-API-Key', rawRead);
    expect(after.status).toBe(401);
  });

  it('scan creation honours Idempotency-Key replay and conflict', async () => {
    seedDevUserWithProject();
    const reg = await register('owner@example.com');
    const token = reg.body.data.token;
    const projectId = projects[0]._id.toString();

    const first = await request(app).post(`/api/v1/projects/${projectId}/scans`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'ci-run-42')
      .send({ config: { maxPages: 5 } });
    expect(first.status).toBe(202);

    const replay = await request(app).post(`/api/v1/projects/${projectId}/scans`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'ci-run-42')
      .send({ config: { maxPages: 5 } });
    expect(replay.status).toBe(202);
    expect(replay.body.data.scanId).toBe(first.body.data.scanId);
    expect(replay.body.data.replayed).toBe(true);
    expect(scans).toHaveLength(1);

    const conflict = await request(app).post(`/api/v1/projects/${projectId}/scans`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'ci-run-42')
      .send({ config: { maxPages: 9 } });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('dev auth only works when explicitly enabled', async () => {
    seedDevUserWithProject();
    const off = await request(app).get('/api/v1/projects');
    expect(off.status).toBe(401);
    process.env.SITEIQ_DEV_AUTH = '1';
    try {
      const on = await request(app).get('/api/v1/projects');
      expect(on.status).toBe(200);
      expect(on.body.total).toBe(1);
    } finally {
      delete process.env.SITEIQ_DEV_AUTH;
    }
  });
});
