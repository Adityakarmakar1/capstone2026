import { describe, it, expect, vi } from 'vitest';
import {
  GitHubClient,
  GitHubError,
  analyzeRepository,
  decryptToken,
  encryptToken,
  mapFindingsToFiles,
  parseRepositoryInput,
  runRepoChecks,
  selectFilesToRead,
  type RepoAnalysisInput,
  type TreeEntry,
} from '../github/agent.js';

const env = { SITEIQ_GITHUB_TOKEN_SECRET: 'test-secret-at-least-16-chars' } as NodeJS.ProcessEnv;

describe('parseRepositoryInput', () => {
  it('accepts owner/name and github.com URLs', () => {
    expect(parseRepositoryInput('Adityakarmakar1/capstone2026')).toEqual({
      owner: 'Adityakarmakar1',
      repo: 'capstone2026',
    });
    expect(parseRepositoryInput('https://github.com/Adityakarmakar1/capstone2026.git')).toEqual({
      owner: 'Adityakarmakar1',
      repo: 'capstone2026',
    });
    expect(parseRepositoryInput('github.com/foo/bar/')).toEqual({ owner: 'foo', repo: 'bar' });
  });

  it('rejects other hosts, paths, and junk', () => {
    expect(parseRepositoryInput('https://gitlab.com/foo/bar')).toBeNull();
    expect(parseRepositoryInput('foo/bar/baz')).toBeNull();
    expect(parseRepositoryInput('foo')).toBeNull();
    expect(parseRepositoryInput('../etc')).toBeNull();
    expect(parseRepositoryInput('')).toBeNull();
  });
});

describe('token encryption', () => {
  it('round-trips and never contains the plaintext', () => {
    const token = 'ghp_1234567890abcdefghijklmnopqrstuv';
    const ciphertext = encryptToken(token, env);
    expect(ciphertext).not.toContain(token);
    expect(ciphertext.startsWith('v1.')).toBe(true);
    expect(decryptToken(ciphertext, env)).toBe(token);
  });

  it('fails with the wrong secret and refuses short/absent prod secrets', () => {
    const ciphertext = encryptToken('ghp_secretvalue123456', env);
    expect(() =>
      decryptToken(ciphertext, { SITEIQ_GITHUB_TOKEN_SECRET: 'other-secret-16-chars!!' } as NodeJS.ProcessEnv)
    ).toThrow();
    expect(() =>
      encryptToken('ghp_x', { NODE_ENV: 'production' } as NodeJS.ProcessEnv)
    ).toThrow(/SITEIQ_GITHUB_TOKEN_SECRET/);
    expect(() =>
      encryptToken('ghp_x', { SITEIQ_GITHUB_TOKEN_SECRET: 'short' } as NodeJS.ProcessEnv)
    ).toThrow();
  });
});

function mockResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  } as any;
}

describe('GitHubClient (mocked fetch)', () => {
  it('fetches repo metadata without a token for public repos', async () => {
    const fetchFn = vi.fn(async (url: string, init: any) => {
      expect(url).toBe('https://api.github.com/repos/foo/bar');
      expect(init.headers.Authorization).toBeUndefined();
      return mockResponse(
        200,
        {
          owner: { login: 'foo' },
          name: 'bar',
          html_url: 'https://github.com/foo/bar',
          default_branch: 'main',
          private: false,
          license: { spdx_id: 'MIT' },
        },
        { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '59', 'x-ratelimit-reset': '1893456000' }
      );
    });
    const client = new GitHubClient({ fetchFn: fetchFn as any, env: {} as NodeJS.ProcessEnv });
    const meta = await client.getRepo('foo', 'bar');
    expect(meta.defaultBranch).toBe('main');
    expect(meta.licenseSpdx).toBe('MIT');
    expect(client.rateLimit?.remaining).toBe(59);
    expect(client.rateLimit?.resetAt).toBe(new Date(1893456000 * 1000).toISOString());
  });

  it('sends the token when supplied and maps 404 honestly', async () => {
    const fetchFn = vi.fn(async (_url: string, init: any) => {
      expect(init.headers.Authorization).toBe('Bearer ghp_test');
      return mockResponse(404, { message: 'Not Found' });
    });
    const client = new GitHubClient({ token: 'ghp_test', fetchFn: fetchFn as any, env: {} as NodeJS.ProcessEnv });
    await expect(client.getRepo('foo', 'private-thing')).rejects.toMatchObject({
      status: 404,
      code: 'REPOSITORY_NOT_FOUND',
    });
    await expect(client.getRepo('foo', 'x')).rejects.toThrow(/private/);
  });

  it('surfaces rate limits with reset time', async () => {
    const fetchFn = vi.fn(async () =>
      mockResponse(403, {}, {
        'x-ratelimit-limit': '60',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '1893456000',
      })
    );
    const client = new GitHubClient({ fetchFn: fetchFn as any, env: {} as NodeJS.ProcessEnv });
    const err = await client.getRepo('foo', 'bar').catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.code).toBe('GITHUB_RATE_LIMITED');
    expect(err.rateLimitResetAt).toBe(new Date(1893456000 * 1000).toISOString());
    expect(err.message).toContain('Connect a GitHub token');
  });

  it('branch protection: 404 unprotected, 403 unknown', async () => {
    const notFound = new GitHubClient({
      fetchFn: (async () => mockResponse(404, {})) as any,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(await notFound.getBranchProtection('foo', 'bar', 'main')).toBe('unprotected');
    const forbidden = new GitHubClient({
      fetchFn: (async () => mockResponse(403, {})) as any,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(await forbidden.getBranchProtection('foo', 'bar', 'main')).toBe('unknown');
  });

  it('decodes file content and returns null for missing/binary', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes('README')) {
        return mockResponse(200, {
          type: 'file',
          size: 5,
          content: Buffer.from('# Hi\n').toString('base64'),
        });
      }
      return mockResponse(404, {});
    });
    const client = new GitHubClient({ fetchFn: fetchFn as any, env: {} as NodeJS.ProcessEnv });
    expect(await client.getFileContent('foo', 'bar', 'README.md', 'main')).toBe('# Hi\n');
    expect(await client.getFileContent('foo', 'bar', 'nope.txt', 'main')).toBeNull();
  });
});

const entry = (path: string, size = 100): TreeEntry => ({ path, type: 'blob', size });

function baseInput(overrides: Partial<RepoAnalysisInput> = {}): RepoAnalysisInput {
  return {
    meta: {
      owner: 'foo',
      repo: 'bar',
      htmlUrl: 'https://github.com/foo/bar',
      defaultBranch: 'main',
      visibility: 'public',
      licenseSpdx: null,
      archived: false,
      pushedAt: null,
    },
    branch: 'main',
    commitSha: 'abc123',
    entries: [],
    treeTruncated: false,
    files: {},
    branchProtection: 'unknown',
    websiteFindings: [],
    ...overrides,
  };
}

describe('repository checks on fixture trees', () => {
  it('flags missing basics and committed secrets', () => {
    const checks = runRepoChecks(
      baseInput({
        entries: [entry('package.json'), entry('.env'), entry('certs/prod.pem'), entry('src/index.js')],
        files: { 'package.json': JSON.stringify({ dependencies: { left: '*' } }) },
      })
    );
    const byId = new Map(checks.map((c) => [c.id, c]));
    expect(byId.get('repo.readme.missing')?.status).toBe('fail');
    expect(byId.get('repo.ci')?.status).toBe('warn');
    expect(byId.get('repo.lockfile.missing')?.status).toBe('fail');
    expect(byId.get('repo.secrets.env-committed')?.severity).toBe('critical');
    expect(byId.get('repo.secrets.key-files')?.status).toBe('fail');
    expect(byId.get('repo.manifest.dependencies')?.status).toBe('warn');
    expect(byId.get('repo.tests')?.status).toBe('warn');
    expect(byId.get('repo.branch-protection')?.status).toBe('unknown');
  });

  it('passes a healthy repo and excludes .env.example', () => {
    const checks = runRepoChecks(
      baseInput({
        meta: { ...baseInput().meta, licenseSpdx: 'MIT' },
        entries: [
          entry('README.md'), entry('LICENSE'), entry('.github/workflows/ci.yml'),
          entry('package.json'), entry('pnpm-lock.yaml'), entry('.env.example'),
          entry('.gitignore'), entry('SECURITY.md'), entry('src/__tests__/a.test.ts'),
          entry('Dockerfile'),
        ],
        files: {
          'README.md': '# Bar\n\n' + 'Useful documentation. '.repeat(20),
          'package.json': JSON.stringify({ scripts: { test: 'vitest' }, dependencies: { express: '^4' } }),
          '.gitignore': 'node_modules/\n.env\n.env.*\n!.env.example\ndist/\n',
        },
        branchProtection: 'protected',
      })
    );
    expect(checks.filter((c) => c.status === 'fail')).toEqual([]);
    expect(checks.find((c) => c.id === 'repo.secrets.env-committed')?.status).toBe('pass');
    expect(checks.find((c) => c.id === 'repo.branch-protection')?.status).toBe('pass');
  });
});

describe('finding → candidate mapping', () => {
  it('maps meta and header findings to candidate files with confidence labels', () => {
    const mappings = mapFindingsToFiles(
      [
        { id: 'f1', ruleId: 'seo.meta-description.missing', title: 'Missing meta', severity: 'medium' },
        { id: 'f2', ruleId: 'sec.csp.missing', title: 'Missing CSP', severity: 'high' },
        { id: 'f3', ruleId: 'unknown.rule', title: '?', severity: 'low' },
      ],
      [entry('apps/web/index.html'), entry('apps/api/src/index.ts'), entry('vercel.json')]
    );
    expect(mappings[0].candidates[0]).toMatchObject({ path: 'apps/web/index.html', confidence: 'high' });
    expect(mappings[0].note).toMatch(/Candidate files only/);
    expect(mappings[1].candidates.map((c) => c.path)).toContain('vercel.json');
    expect(mappings[2].candidates).toEqual([]);
  });
});

describe('patch proposals', () => {
  it('generates gitignore/readme/ci/security/meta/header diffs, never secrets', () => {
    const result = analyzeRepository(
      baseInput({
        entries: [entry('package.json'), entry('index.html')],
        files: {
          'package.json': JSON.stringify({
            scripts: { test: 'vitest run' },
            dependencies: { express: '^4.19.0' },
          }),
          'index.html': '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8" />\n</head>\n<body></body>\n</html>\n',
        },
        websiteFindings: [
          { id: 'f1', ruleId: 'seo.meta-description.missing', title: 'Missing meta', severity: 'medium' },
          { id: 'f2', ruleId: 'sec.csp.missing', title: 'Missing CSP', severity: 'high' },
        ],
      })
    );
    const ids = result.proposals.map((p) => p.id);
    expect(ids).toContain('add-gitignore');
    expect(ids).toContain('add-readme');
    expect(ids).toContain('add-ci-workflow');
    expect(ids).toContain('add-security-policy');
    expect(ids).toContain('add-meta-placeholders');
    expect(ids).toContain('security-headers-snippet');

    const meta = result.proposals.find((p) => p.id === 'add-meta-placeholders')!;
    expect(meta.diff).toContain('diff --git a/index.html b/index.html');
    expect(meta.diff).toContain('+    <meta name="description"');
    expect(meta.diff).toContain(' <head>');

    const ci = result.proposals.find((p) => p.id === 'add-ci-workflow')!;
    expect(ci.diff).toContain('npm ci');
    expect(ci.diff).toContain('npm test');

    const allDiffs = result.proposals.map((p) => p.diff).join('\n');
    expect(allDiffs).not.toMatch(/ghp_|github_pat_/);
    expect(result.scope.checksNotRun.map((c) => c.check)).toContain('Pull request creation');
    expect(result.summary.proposals).toBe(result.proposals.length);
  });

  it('extends an existing .gitignore with an append diff', () => {
    const result = analyzeRepository(
      baseInput({
        entries: [entry('.gitignore'), entry('package.json'), entry('package-lock.json')],
        files: {
          '.gitignore': 'dist/\n',
          'package.json': JSON.stringify({ dependencies: {} }),
        },
      })
    );
    const proposal = result.proposals.find((p) => p.id === 'extend-gitignore');
    expect(proposal?.diff).toContain('+.env');
    expect(proposal?.diff).toContain('+node_modules/');
  });
});

describe('selectFilesToRead', () => {
  it('bounds reads and picks the informative files', () => {
    const entries = [
      entry('README.md'), entry('.gitignore'), entry('package.json'),
      entry('apps/web/index.html'), entry('huge.bin', 10_000_000),
      ...Array.from({ length: 50 }, (_, i) => entry(`src/file${i}.ts`)),
    ];
    const selected = selectFilesToRead(entries);
    expect(selected).toContain('README.md');
    expect(selected).toContain('apps/web/index.html');
    expect(selected).not.toContain('huge.bin');
    expect(selected.length).toBeLessThanOrEqual(24);
  });
});
