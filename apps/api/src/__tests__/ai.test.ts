import { describe, it, expect, vi } from 'vitest';
import {
  aiStatus,
  buildEvidencePack,
  buildMessages,
  createOpenAiCompatibleAdapter,
  evidenceHash,
  explainFinding,
  getAiConfig,
  parseExplanation,
  sanitizeForPrompt,
  type LlmAdapter,
} from '../ai/explain.js';

const finding = {
  ruleId: 'security.headers.missing-csp',
  category: 'security',
  severity: 'high',
  confidence: 1,
  confidenceClass: 'confirmed_observation',
  title: 'Missing Content-Security-Policy',
  description: 'No CSP header observed.',
  evidence: { type: 'response_headers', excerpt: 'x-frame-options: DENY', apiKey: 'should-not-leak' },
  fix: { summary: 'Add a CSP header.', docsUrl: 'https://example.com/csp' },
  affectedPages: [{ url: 'https://example.com/' }],
  affectedCount: 1,
  analyzerVersion: '0.3.0',
};
const rule = { name: 'CSP', rationale: 'r', remediation: 'm', owasp: { wstg: ['WSTG-CONF-12'] } };

const validJson = JSON.stringify({
  summary: 'The site sends no CSP header.',
  whyItMatters: 'Browsers cannot restrict script sources.',
  howToFix: ['Add a Content-Security-Policy response header.'],
  evidenceRefs: ['finding.evidence', 'rule.owasp'],
  caveats: [],
});

describe('AI config / status', () => {
  it('reports not configured without a key and never exposes one', () => {
    const status = aiStatus({} as NodeJS.ProcessEnv);
    expect(status.configured).toBe(false);
    expect(status.requiredEnv).toContain('SITEIQ_AI_API_KEY');
    expect(JSON.stringify(status)).not.toMatch(/key.*[A-Za-z0-9]{20,}/i);
  });

  it('defaults to Groq OpenAI-compatible endpoint with env overrides', () => {
    const c = getAiConfig({ SITEIQ_AI_API_KEY: 'test-key' } as NodeJS.ProcessEnv);
    expect(c.configured).toBe(true);
    expect(c.baseUrl).toBe('https://api.groq.com/openai/v1');
    expect(c.model).toBe('openai/gpt-oss-20b');
    const custom = getAiConfig({
      SITEIQ_AI_API_KEY: 'k',
      SITEIQ_AI_MODEL: 'other/model',
      SITEIQ_AI_BASE_URL: 'https://example.com/v1/',
    } as NodeJS.ProcessEnv);
    expect(custom.model).toBe('other/model');
    expect(custom.baseUrl).toBe('https://example.com/v1');
  });
});

describe('evidence pack', () => {
  it('includes only allowed fields, OWASP + confidence, and strips secrets', () => {
    const pack = buildEvidencePack(finding, rule);
    const text = JSON.stringify(pack);
    expect(text).not.toContain('should-not-leak');
    expect(text).toContain('[redacted]');
    expect(pack.evidenceRefs).toContain('rule.owasp');
    expect(pack.evidenceRefs).toContain('finding.confidenceClass');
    expect((pack.finding as any).fingerprint).toBeUndefined();
  });

  it('prompt constrains to supplied evidence and treats it as untrusted', () => {
    const messages = buildMessages(buildEvidencePack(finding, rule));
    expect(messages[0].content).toMatch(/ONLY the evidence/);
    expect(messages[0].content).toMatch(/untrusted/);
    expect(messages[0].content).toMatch(/must not invent/);
  });

  it('hash is stable for identical evidence (cache key)', () => {
    expect(evidenceHash(buildEvidencePack(finding, rule))).toBe(
      evidenceHash(buildEvidencePack(finding, rule))
    );
  });

  it('sanitizer redacts bearer tokens in strings', () => {
    expect(sanitizeForPrompt('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).not.toContain(
      'abcdefghijklmnopqrstuvwxyz'
    );
  });
});

describe('explanation validation', () => {
  const refs = buildEvidencePack(finding, rule).evidenceRefs;

  it('accepts strict schema output citing supplied evidence', () => {
    expect(parseExplanation(validJson, refs).summary).toMatch(/CSP/);
  });

  it('rejects malformed / extra-field output', () => {
    expect(() => parseExplanation('not json', refs)).toThrow();
    expect(() =>
      parseExplanation(JSON.stringify({ ...JSON.parse(validJson), invented: 1 }), refs)
    ).toThrow();
  });

  it('rejects output citing no supplied evidence', () => {
    const bad = JSON.stringify({ ...JSON.parse(validJson), evidenceRefs: ['made.up'] });
    expect(() => parseExplanation(bad, refs)).toThrow(/no supplied evidence/);
  });
});

describe('explainFinding with mocked provider', () => {
  const pack = buildEvidencePack(finding, rule);
  const okAdapter: LlmAdapter = {
    complete: vi.fn(async () => ({
      content: validJson,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      latencyMs: 42,
    })),
  };

  it('returns validated explanation with usage', async () => {
    const out = await explainFinding(pack, okAdapter);
    expect(out.explanation.howToFix).toHaveLength(1);
    expect(out.usage.totalTokens).toBe(15);
    expect(out.attempts).toBe(1);
  });

  it('retries once with repair prompt on invalid output, then succeeds', async () => {
    let calls = 0;
    const flaky: LlmAdapter = {
      complete: vi.fn(async () => ({
        content: ++calls === 1 ? 'garbage' : validJson,
        usage: { promptTokens: null, completionTokens: null, totalTokens: null },
        latencyMs: 1,
      })),
    };
    const out = await explainFinding(pack, flaky);
    expect(out.attempts).toBe(2);
  });

  it('fails honestly after two invalid outputs', async () => {
    const bad: LlmAdapter = {
      complete: vi.fn(async () => ({
        content: '{"nope":true}',
        usage: { promptTokens: null, completionTokens: null, totalTokens: null },
        latencyMs: 1,
      })),
    };
    await expect(explainFinding(pack, bad)).rejects.toThrow(/schema validation/);
  });

  it('propagates provider errors', async () => {
    const down: LlmAdapter = {
      complete: vi.fn(async () => {
        throw new Error('AI provider returned HTTP 500');
      }),
    };
    await expect(explainFinding(pack, down)).rejects.toThrow(/HTTP 500/);
  });
});

describe('OpenAI-compatible adapter (mocked fetch)', () => {
  const config = getAiConfig({ SITEIQ_AI_API_KEY: 'test-key' } as NodeJS.ProcessEnv);

  it('posts chat completion with JSON mode and parses usage', async () => {
    const fetchFn = vi.fn(async (_url: any, init: any) => {
      const body = JSON.parse(init.body);
      expect(body.response_format).toEqual({ type: 'json_object' });
      expect(init.headers.Authorization).toBe('Bearer test-key');
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: validJson } }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        }),
      } as any;
    });
    const adapter = createOpenAiCompatibleAdapter(config, fetchFn as any);
    const result = await adapter.complete([{ role: 'user', content: 'x' }]);
    expect(result.usage.totalTokens).toBe(5);
    expect(fetchFn.mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/chat/completions');
  });

  it('throws status-only error on provider failure (no key/body leak)', async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401 }) as any);
    const adapter = createOpenAiCompatibleAdapter(config, fetchFn as any);
    await expect(adapter.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(
      'AI provider returned HTTP 401'
    );
  });
});
