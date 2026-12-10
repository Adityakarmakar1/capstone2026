import { describe, expect, it, vi } from 'vitest';
import {
  SiteIQAuthError,
  SiteIQClient,
  SiteIQNotFoundError,
  SiteIQRateLimitError,
  SiteIQTimeoutError,
  SiteIQValidationError,
  type FetchLike,
} from '../index.ts';

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('@siteiq/sdk client', () => {
  it('sends the API key header and unwraps data', async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      jsonResponse(200, { data: [{ id: 'p1', name: 'Site' }], total: 1 })
    );
    const client = new SiteIQClient({
      baseUrl: 'http://localhost:4000/api/v1/',
      apiKey: 'siq_live_test',
      fetch: fetchMock,
    });
    const result = await client.listProjects();
    expect(result.total).toBe(1);
    expect(result.data[0].id).toBe('p1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:4000/api/v1/projects');
    expect(init?.headers?.['X-API-Key']).toBe('siq_live_test');
  });

  it('createScan sends Idempotency-Key and keeps it out of the body', async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      jsonResponse(202, { data: { scanId: 's1', replayed: true } })
    );
    const client = new SiteIQClient({ apiKey: 'k', fetch: fetchMock });
    const result = await client.createScan('p1', {
      targetUrl: 'https://example.com/',
      idempotencyKey: 'ci-run-42',
    });
    expect(result).toEqual({ scanId: 's1', replayed: true });
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.headers?.['Idempotency-Key']).toBe('ci-run-42');
    expect(JSON.parse(init?.body ?? '{}')).toEqual({ targetUrl: 'https://example.com/' });
  });

  it('maps API errors to typed errors with code and details', async () => {
    const cases: Array<[number, unknown, unknown, string]> = [
      [401, { error: { code: 'UNAUTHORIZED', message: 'bad key' } }, SiteIQAuthError, 'UNAUTHORIZED'],
      [404, { error: { code: 'NOT_FOUND', message: 'gone' } }, SiteIQNotFoundError, 'NOT_FOUND'],
      [
        422,
        { error: { code: 'COMPARISON_NOT_COMPARABLE', message: 'no', details: { reasons: ['x'] } } },
        SiteIQValidationError,
        'COMPARISON_NOT_COMPARABLE',
      ],
    ];
    for (const [status, body, klass, code] of cases) {
      const client = new SiteIQClient({
        apiKey: 'k',
        fetch: async () => jsonResponse(status, body),
      });
      await expect(client.getProject('p1')).rejects.toBeInstanceOf(klass as never);
      await expect(client.getProject('p1')).rejects.toMatchObject({ status, code });
    }
  });

  it('surfaces rate-limit retry-after', async () => {
    const client = new SiteIQClient({
      apiKey: 'k',
      fetch: async () =>
        jsonResponse(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'retry-after': '30' }),
    });
    const err = await client.listProjects().catch((e) => e);
    expect(err).toBeInstanceOf(SiteIQRateLimitError);
    expect(err.retryAfterSeconds).toBe(30);
  });

  it('keeps error.data for AI not-configured responses', async () => {
    const client = new SiteIQClient({
      apiKey: 'k',
      fetch: async () =>
        jsonResponse(503, {
          error: { code: 'AI_NOT_CONFIGURED', message: 'no key' },
          data: { id: 'run1', status: 'not_configured' },
        }),
    });
    const err = await client.explainFinding('f1').catch((e) => e);
    expect(err.code).toBe('AI_NOT_CONFIGURED');
    expect(err.data).toEqual({ id: 'run1', status: 'not_configured' });
  });

  it('times out a hung request', async () => {
    const fetchMock: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const client = new SiteIQClient({ apiKey: 'k', fetch: fetchMock, timeoutMs: 20 });
    await expect(client.health()).rejects.toBeInstanceOf(SiteIQTimeoutError);
  });

  it('waitForScan polls until crawl and analysis complete', async () => {
    const states = [
      { id: 's1', status: 'running', analysisStatus: null },
      { id: 's1', status: 'completed', analysisStatus: 'running' },
      { id: 's1', status: 'completed', analysisStatus: 'completed', scores: { overall: 90 } },
    ];
    let call = 0;
    const client = new SiteIQClient({
      apiKey: 'k',
      fetch: async () => jsonResponse(200, { data: states[Math.min(call++, states.length - 1)] }),
    });
    const seen: string[] = [];
    const scan = await client.waitForScan('s1', {
      pollMs: 1,
      timeoutMs: 5_000,
      onPoll: (s) => seen.push(`${s.status}/${s.analysisStatus}`),
    });
    expect(scan.scores?.overall).toBe(90);
    expect(seen).toEqual(['running/null', 'completed/running', 'completed/completed']);
  });

  it('waitForScan returns failed scans instead of throwing', async () => {
    const client = new SiteIQClient({
      apiKey: 'k',
      fetch: async () =>
        jsonResponse(200, { data: { id: 's1', status: 'failed', analysisStatus: null } }),
    });
    const scan = await client.waitForScan('s1', { pollMs: 1 });
    expect(scan.status).toBe('failed');
  });

  it('waitForScan times out with the last observed scan', async () => {
    const client = new SiteIQClient({
      apiKey: 'k',
      fetch: async () =>
        jsonResponse(200, { data: { id: 's1', status: 'running', analysisStatus: null } }),
    });
    const err = await client
      .waitForScan('s1', { pollMs: 5, timeoutMs: 30 })
      .catch((e) => e);
    expect(err).toBeInstanceOf(SiteIQTimeoutError);
    expect(err.lastScan.status).toBe('running');
  });

  it('waitForScan honours an abort signal', async () => {
    const controller = new AbortController();
    const client = new SiteIQClient({
      apiKey: 'k',
      fetch: async () =>
        jsonResponse(200, { data: { id: 's1', status: 'running', analysisStatus: null } }),
    });
    const promise = client.waitForScan('s1', { pollMs: 1_000, signal: controller.signal });
    setTimeout(() => controller.abort(new Error('user stopped')), 10);
    await expect(promise).rejects.toThrow('user stopped');
  });

  it('builds findings query strings', async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      jsonResponse(200, { data: [], summary: {}, pagination: {} })
    );
    const client = new SiteIQClient({ apiKey: 'k', fetch: fetchMock });
    await client.listFindings('s1', { severity: 'high', category: 'seo', limit: 5 });
    expect(fetchMock.mock.calls[0][0]).toContain('/api/v1/scans/s1/findings?');
    expect(fetchMock.mock.calls[0][0]).toContain('severity=high');
    expect(fetchMock.mock.calls[0][0]).toContain('limit=5');
  });
});
