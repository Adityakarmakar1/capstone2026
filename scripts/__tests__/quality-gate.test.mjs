import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate, mergeThresholds, parseArgs, runGate } from '../quality-gate.mjs';

const scanWith = (scores) => ({
  id: 'scan-1',
  status: 'completed',
  analysisStatus: 'completed',
  scores: { overall: 90, byCategory: { seo: 85, security: 95 }, countsBySeverity: { critical: 0, high: 1 }, totalFindings: 3, ...scores },
});

describe('evaluateGate', () => {
  it('passes when thresholds are met', () => {
    const { verdict } = evaluateGate(scanWith(), { fail: { minOverall: 80, maxCritical: 0, maxHigh: 5 }, warn: {} });
    assert.equal(verdict, 'PASS');
  });

  it('fails on critical findings above the cap (default policy)', () => {
    const { verdict, lines } = evaluateGate(
      scanWith({ countsBySeverity: { critical: 2, high: 0 } }),
      mergeThresholds(null, parseArgs([]))
    );
    assert.equal(verdict, 'FAIL');
    assert.ok(lines.some((l) => l.label === 'critical findings' && !l.ok));
  });

  it('fails below overall / category minimums', () => {
    const { verdict } = evaluateGate(scanWith({ overall: 60 }), {
      fail: { minOverall: 80, categoryMinimums: { security: 99 } },
      warn: {},
    });
    assert.equal(verdict, 'FAIL');
  });

  it('warns (not fails) when only warn thresholds are violated', () => {
    const { verdict } = evaluateGate(scanWith({ overall: 85 }), {
      fail: { minOverall: 80 },
      warn: { minOverall: 90 },
    });
    assert.equal(verdict, 'WARN');
  });

  it('skips category minimums for categories not scored (e.g. e-commerce)', () => {
    const { verdict, lines } = evaluateGate(scanWith(), {
      fail: { categoryMinimums: { ecommerce: 80 } },
      warn: {},
    });
    assert.equal(verdict, 'PASS');
    assert.ok(lines[0].skipped);
  });

  it('fails when scores are missing', () => {
    assert.equal(evaluateGate({ status: 'completed', scores: null }, { fail: {}, warn: {} }).verdict, 'FAIL');
  });
});

function mockFetch(responses) {
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    calls.push({ url, options });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected fetch: ${url}`);
    return {
      ok: next.status < 400,
      status: next.status,
      statusText: '',
      json: async () => next.body,
    };
  };
  return { fetchFn, calls };
}

const ok = (body) => ({ status: 200, body });

describe('runGate', () => {
  it('triggers a scan with an idempotency key, polls, and passes', async () => {
    const { fetchFn, calls } = mockFetch([
      { status: 202, body: { data: { scanId: 'scan-9' } } },
      ok({ data: { ...scanWith(), status: 'running', analysisStatus: null, scores: null } }),
      ok({ data: scanWith() }),
    ]);
    const logs = [];
    const { verdict } = await runGate({
      args: { projectId: 'proj-1', minOverall: 80, pollMs: 1 },
      env: { SITEIQ_API_KEY: 'siq_live_test' },
      fetchFn,
      log: (m) => logs.push(m),
      sleep: async () => {},
    });
    assert.equal(verdict, 'PASS');
    assert.match(calls[0].url, /\/api\/v1\/projects\/proj-1\/scans$/);
    assert.equal(calls[0].options.headers['X-API-Key'], 'siq_live_test');
    assert.ok(calls[0].options.headers['Idempotency-Key']);
    assert.match(logs.join('\n'), /Quality gate: PASS/);
  });

  it('gates an existing scan without triggering one', async () => {
    const { fetchFn, calls } = mockFetch([ok({ data: scanWith({ countsBySeverity: { critical: 1 } }) })]);
    const { verdict } = await runGate({
      args: { scanId: 'scan-1' },
      env: { SITEIQ_API_KEY: 'k' },
      fetchFn,
      log: () => {},
      sleep: async () => {},
    });
    assert.equal(verdict, 'FAIL'); // default maxCritical = 0
    assert.equal(calls.length, 1);
  });

  it('fails the gate when the scan itself fails', async () => {
    const { fetchFn } = mockFetch([
      ok({ data: { id: 's', status: 'failed', analysisStatus: null, scores: null, errorMessage: 'boom' } }),
    ]);
    const { verdict } = await runGate({
      args: { scanId: 's' },
      env: { SITEIQ_API_KEY: 'k' },
      fetchFn,
      log: () => {},
      sleep: async () => {},
    });
    assert.equal(verdict, 'FAIL');
  });

  it('throws (operational error) without an API key', async () => {
    await assert.rejects(
      () => runGate({ args: { scanId: 's' }, env: {}, fetchFn: async () => { throw new Error('no'); }, log: () => {} }),
      /SITEIQ_API_KEY is required/
    );
  });

  it('throws on API errors with status and message', async () => {
    const { fetchFn } = mockFetch([
      { status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } } },
    ]);
    await assert.rejects(
      () => runGate({ args: { scanId: 's' }, env: { SITEIQ_API_KEY: 'bad' }, fetchFn, log: () => {} }),
      /401: Invalid API key/
    );
  });

  it('times out waiting for a stuck scan', async () => {
    const { fetchFn } = mockFetch([
      ok({ data: { id: 's', status: 'running', analysisStatus: null, scores: null } }),
      ok({ data: { id: 's', status: 'running', analysisStatus: null, scores: null } }),
    ]);
    let t = 0;
    await assert.rejects(
      () =>
        runGate({
          args: { scanId: 's', timeoutMs: 10, pollMs: 1 },
          env: { SITEIQ_API_KEY: 'k' },
          fetchFn,
          log: () => {},
          sleep: async () => { t += 20; },
          now: () => t,
        }),
      /Timed out/
    );
  });
});
