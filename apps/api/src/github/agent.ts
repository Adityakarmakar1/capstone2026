import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type {
  RepoCheck,
  RepoFindingMapping,
  RepoPatchProposal,
} from '@siteiq/shared';

/**
 * Phase 6 — GitHub Developer Agent.
 *
 * Blueprint contract: turn approved automatable findings into minimal,
 * testable repository changes; PR creation requires approval; repository
 * code is untrusted; never commit credentials.
 *
 * Repo reality (no GitHub App installation): a repository is connected by
 * owner/name and read via the GitHub REST API — public repos need no
 * token; a user-supplied token (private repos / higher rate limits) is
 * stored AES-GCM encrypted and never returned or logged. Analysis is
 * read-only and deterministic: tree + a bounded set of file contents,
 * never executing repository code. Fix proposals are downloadable diffs
 * for human review — SiteIQ never commits, branches, or opens PRs
 * (that write path is explicitly not built).
 */

export const REPO_ANALYZER_VERSION = 'repo-1.0.0';
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES_READ = 24;

// ─── Repository input parsing ────────────────────────────

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function parseRepositoryInput(input: string): { owner: string; repo: string } | null {
  const raw = input.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  let path = raw;
  if (/^https?:\/\//i.test(raw) || raw.startsWith('github.com/')) {
    try {
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return null;
      path = url.pathname.replace(/^\/+/, '');
    } catch {
      return null;
    }
  }
  const parts = path.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') return null;
  return { owner, repo };
}

// ─── Token encryption at rest (AES-256-GCM) ──────────────

/**
 * Key derived from SITEIQ_GITHUB_TOKEN_SECRET, falling back to
 * SITEIQ_JWT_SECRET. In production one of them must be set before a
 * token can be stored; locally a dev-only fallback mirrors Phase 8 auth.
 */
function tokenKey(env: NodeJS.ProcessEnv): Buffer | null {
  const secret = env.SITEIQ_GITHUB_TOKEN_SECRET?.trim() || env.SITEIQ_JWT_SECRET?.trim();
  if (secret) {
    if (secret.length < 16) return null;
    return createHash('sha256').update(`siteiq-github-token:${secret}`).digest();
  }
  if (env.NODE_ENV === 'production') return null;
  return createHash('sha256').update('siteiq-github-token:dev-only-fallback').digest();
}

export function tokenEncryptionConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return tokenKey(env) !== null;
}

export function encryptToken(token: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = tokenKey(env);
  if (!key) {
    throw new Error(
      'SITEIQ_GITHUB_TOKEN_SECRET (or SITEIQ_JWT_SECRET, min 16 chars) must be set before storing a GitHub token.'
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join('.');
}

export function decryptToken(ciphertext: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = tokenKey(env);
  if (!key) throw new Error('GitHub token decryption is not configured on this server.');
  const [version, iv, tag, data] = ciphertext.split('.');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Stored GitHub token is unreadable.');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

// ─── GitHub REST client (fetch-injectable, read-only) ────

export class GitHubError extends Error {
  status: number;
  code: string;
  rateLimitResetAt: string | null;
  constructor(status: number, code: string, message: string, rateLimitResetAt: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.rateLimitResetAt = rateLimitResetAt;
  }
}

export interface RateLimitInfo {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
}

export interface RepoMeta {
  owner: string;
  repo: string;
  htmlUrl: string;
  defaultBranch: string;
  visibility: 'public' | 'private';
  licenseSpdx: string | null;
  archived: boolean;
  pushedAt: string | null;
}

export interface TreeEntry {
  path: string;
  type: 'blob' | 'tree' | string;
  size: number | null;
}

type FetchFn = typeof fetch;

export class GitHubClient {
  rateLimit: RateLimitInfo | null = null;
  private baseUrl: string;
  private token: string | null;
  private fetchFn: FetchFn;
  private timeoutMs: number;

  constructor(opts: { token?: string | null; fetchFn?: FetchFn; env?: NodeJS.ProcessEnv } = {}) {
    const env = opts.env ?? process.env;
    this.baseUrl = (env.SITEIQ_GITHUB_API_BASE_URL?.trim() || 'https://api.github.com').replace(/\/$/, '');
    this.token = opts.token?.trim() || null;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = Math.min(Math.max(parseInt(env.SITEIQ_GITHUB_TIMEOUT_MS || '20000'), 1000), 60000);
  }

  private async request(path: string): Promise<any> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'SiteIQ',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new GitHubError(502, 'GITHUB_UNREACHABLE', 'Could not reach the GitHub API.');
    }

    const limit = res.headers.get('x-ratelimit-limit');
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = res.headers.get('x-ratelimit-reset');
    if (limit || remaining || reset) {
      this.rateLimit = {
        limit: limit ? parseInt(limit) : null,
        remaining: remaining ? parseInt(remaining) : null,
        resetAt: reset ? new Date(parseInt(reset) * 1000).toISOString() : null,
      };
    }

    if (res.ok) return res.json().catch(() => null);

    // Never echo GitHub's body (could contain anything); status-only errors.
    if (res.status === 404) {
      // GitHub returns 404 for both missing and private-without-access.
      throw new GitHubError(
        404,
        'REPOSITORY_NOT_FOUND',
        'Repository not found, or it is private and the supplied token (if any) cannot access it.'
      );
    }
    if (res.status === 401) {
      throw new GitHubError(401, 'GITHUB_TOKEN_INVALID', 'GitHub rejected the supplied token.');
    }
    if (
      res.status === 429 ||
      (res.status === 403 && (remaining === '0' || res.headers.get('retry-after')))
    ) {
      const retryAfter = res.headers.get('retry-after');
      const resetAt =
        this.rateLimit?.resetAt ??
        (retryAfter ? new Date(Date.now() + parseInt(retryAfter) * 1000).toISOString() : null);
      throw new GitHubError(
        429,
        'GITHUB_RATE_LIMITED',
        `GitHub API rate limit reached${resetAt ? `; resets at ${resetAt}` : ''}. ${
          this.token ? 'Wait for the reset.' : 'Connect a GitHub token for a higher limit, or wait for the reset.'
        }`,
        resetAt
      );
    }
    if (res.status === 403) {
      throw new GitHubError(403, 'GITHUB_FORBIDDEN', 'GitHub denied access to this resource with the supplied credentials.');
    }
    if (res.status === 409) {
      throw new GitHubError(409, 'REPOSITORY_EMPTY', 'Repository is empty; there is nothing to analyze yet.');
    }
    throw new GitHubError(502, 'GITHUB_ERROR', `GitHub API returned HTTP ${res.status}.`);
  }

  async getRepo(owner: string, repo: string): Promise<RepoMeta> {
    const data = await this.request(`/repos/${owner}/${repo}`);
    return {
      owner: data.owner?.login ?? owner,
      repo: data.name ?? repo,
      htmlUrl: data.html_url ?? `https://github.com/${owner}/${repo}`,
      defaultBranch: data.default_branch ?? 'main',
      visibility: data.private ? 'private' : 'public',
      licenseSpdx: data.license?.spdx_id ?? null,
      archived: Boolean(data.archived),
      pushedAt: data.pushed_at ?? null,
    };
  }

  /** Branch head commit; 404 surfaces as REPOSITORY_NOT_FOUND-style error. */
  async getBranch(owner: string, repo: string, branch: string): Promise<{ sha: string }> {
    try {
      const data = await this.request(
        `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`
      );
      return { sha: data.commit?.sha ?? '' };
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) {
        throw new GitHubError(404, 'BRANCH_NOT_FOUND', `Branch '${branch}' was not found in ${owner}/${repo}.`);
      }
      throw err;
    }
  }

  async getTree(
    owner: string,
    repo: string,
    sha: string
  ): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
    const data = await this.request(
      `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(sha)}?recursive=1`
    );
    const entries: TreeEntry[] = (Array.isArray(data?.tree) ? data.tree : []).map((e: any) => ({
      path: String(e.path),
      type: String(e.type),
      size: typeof e.size === 'number' ? e.size : null,
    }));
    return { entries, truncated: Boolean(data?.truncated) };
  }

  /** File content (utf8), or null when missing/too large/binary. */
  async getFileContent(
    owner: string,
    repo: string,
    path: string,
    ref: string
  ): Promise<string | null> {
    let data: any;
    try {
      data = await this.request(
        `/repos/${owner}/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`
      );
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return null;
      throw err;
    }
    if (!data || data.type !== 'file' || typeof data.content !== 'string') return null;
    if (typeof data.size === 'number' && data.size > MAX_FILE_BYTES) return null;
    const buf = Buffer.from(data.content.replace(/\n/g, ''), 'base64');
    if (buf.includes(0)) return null; // binary
    return buf.toString('utf8');
  }

  /**
   * Branch protection: 'protected' | 'unprotected' | 'unknown'.
   * 404 means no protection rules (when we can see the repo); 403 means
   * the token lacks admin permission, so the state is honestly unknown.
   */
  async getBranchProtection(
    owner: string,
    repo: string,
    branch: string
  ): Promise<'protected' | 'unprotected' | 'unknown'> {
    try {
      await this.request(
        `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}/protection`
      );
      return 'protected';
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return 'unprotected';
      if (err instanceof GitHubError && (err.status === 403 || err.status === 401)) return 'unknown';
      throw err;
    }
  }
}

// ─── Deterministic repository checks ─────────────────────

export interface WebsiteFindingLike {
  id?: string | null;
  ruleId: string;
  title: string;
  severity: string;
}

export interface RepoAnalysisInput {
  meta: RepoMeta;
  branch: string;
  commitSha: string | null;
  entries: TreeEntry[];
  treeTruncated: boolean;
  /** Bounded file contents actually read (path → utf8). */
  files: Record<string, string>;
  branchProtection: 'protected' | 'unprotected' | 'unknown';
  websiteFindings: WebsiteFindingLike[];
}

export interface RepoAnalysisResult {
  summary: {
    files: number;
    checksPass: number;
    checksWarn: number;
    checksFail: number;
    checksUnknown: number;
    proposals: number;
    mappedFindings: number;
  };
  checks: RepoCheck[];
  findingMappings: RepoFindingMapping[];
  proposals: RepoPatchProposal[];
  scope: {
    branch: string;
    commitSha: string | null;
    treeEntries: number;
    treeTruncated: boolean;
    filesRead: string[];
    checksRun: string[];
    checksNotRun: { check: string; reason: string }[];
  };
}

const base = (p: string) => p.split('/').pop() ?? p;
const isRoot = (p: string) => !p.includes('/');

function check(
  partial: Omit<RepoCheck, 'confidence' | 'confidenceClass'> &
    Partial<Pick<RepoCheck, 'confidence' | 'confidenceClass'>>
): RepoCheck {
  return { confidence: 1, confidenceClass: 'confirmed_observation', ...partial };
}

const MANIFESTS: Record<string, string> = {
  'package.json': 'npm/pnpm/yarn',
  'requirements.txt': 'pip',
  'pyproject.toml': 'python',
  'Pipfile': 'pipenv',
  'go.mod': 'go',
  'Cargo.toml': 'cargo',
  'composer.json': 'composer',
  'Gemfile': 'bundler',
  'pom.xml': 'maven',
  'build.gradle': 'gradle',
};
const LOCKFILES = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lockb',
  'poetry.lock',
  'Pipfile.lock',
  'go.sum',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
];

function parsePackageJson(files: Record<string, string>): any | null {
  const raw = files['package.json'];
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function runRepoChecks(input: RepoAnalysisInput): RepoCheck[] {
  const { meta, entries, files } = input;
  const paths = entries.filter((e) => e.type === 'blob').map((e) => e.path);
  const lower = new Map(paths.map((p) => [p.toLowerCase(), p]));
  const has = (name: string) => lower.get(name.toLowerCase());
  const checks: RepoCheck[] = [];

  // README presence + quality signals
  const readme = paths.find((p) => isRoot(p) && /^readme(\.(md|rst|txt))?$/i.test(p));
  if (!readme) {
    checks.push(check({
      id: 'repo.readme.missing', title: 'No README at repository root', status: 'fail',
      severity: 'medium',
      description: 'No README file was found at the repository root.',
      evidence: { paths: [] },
      remediation: 'Add a README.md describing what the project is, how to run it, and how to test it.',
    }));
  } else {
    const content = files[readme];
    const thin = content !== undefined && content.trim().length < 200;
    const noHeading = content !== undefined && !/^#{1,6}\s/m.test(content);
    checks.push(check({
      id: 'repo.readme.quality',
      title: thin || noHeading ? 'README is very thin' : 'README present',
      status: content === undefined ? 'unknown' : thin || noHeading ? 'warn' : 'pass',
      severity: thin || noHeading ? 'low' : 'info',
      confidenceClass: content === undefined ? 'potential' : 'confirmed_observation',
      description:
        content === undefined
          ? `${readme} exists but its content was not read (size/binary limit), so quality is unknown.`
          : thin
            ? `${readme} is under 200 characters.`
            : noHeading
              ? `${readme} has no Markdown headings.`
              : `${readme} exists with substantive content.`,
      evidence: { paths: [readme], data: content !== undefined ? { chars: content.length } : {} },
      remediation: 'Keep the README current: purpose, setup, run, and test instructions.',
    }));
  }

  // License
  const licenseFile = paths.find((p) => isRoot(p) && /^(licen[cs]e|copying)(\..*)?$/i.test(p));
  checks.push(check({
    id: 'repo.license',
    title: meta.licenseSpdx || licenseFile ? 'License present' : 'No license detected',
    status: meta.licenseSpdx || licenseFile ? 'pass' : 'warn',
    severity: meta.licenseSpdx || licenseFile ? 'info' : 'low',
    description: meta.licenseSpdx
      ? `GitHub detects license ${meta.licenseSpdx}.`
      : licenseFile
        ? `${licenseFile} exists (GitHub did not classify it).`
        : 'No LICENSE file and GitHub detects no license; reuse rights are unclear.',
    evidence: { paths: licenseFile ? [licenseFile] : [], data: { spdx: meta.licenseSpdx } },
    remediation: 'Add a LICENSE file if the code is meant to be reused.',
  }));

  // CI workflows
  const workflows = paths.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(p));
  checks.push(check({
    id: 'repo.ci',
    title: workflows.length ? 'CI workflows present' : 'No GitHub Actions CI workflows',
    status: workflows.length ? 'pass' : 'warn',
    severity: workflows.length ? 'info' : 'medium',
    description: workflows.length
      ? `${workflows.length} workflow file(s) under .github/workflows.`
      : 'No .github/workflows/*.yml files; nothing runs tests/build automatically on push.',
    evidence: { paths: workflows.slice(0, 10) },
    remediation: 'Add a CI workflow that installs, typechecks/tests, and builds on push and pull requests.',
  }));

  // Manifests + lockfiles
  const manifests = paths.filter((p) => isRoot(p) && MANIFESTS[p]);
  const locks = paths.filter((p) => isRoot(p) && LOCKFILES.includes(p));
  const jsLocks = locks.filter((p) => ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb'].includes(p));
  if (has('package.json') && jsLocks.length === 0) {
    checks.push(check({
      id: 'repo.lockfile.missing', title: 'package.json without a lockfile', status: 'fail',
      severity: 'medium',
      description: 'A root package.json exists but no JS lockfile is committed; installs are not reproducible.',
      evidence: { paths: ['package.json'] },
      remediation: 'Commit the lockfile your package manager generates (pnpm-lock.yaml / package-lock.json / yarn.lock).',
    }));
  } else if (jsLocks.length > 1) {
    checks.push(check({
      id: 'repo.lockfile.multiple', title: 'Multiple JS lockfiles committed', status: 'warn',
      severity: 'low',
      description: `More than one JS lockfile is committed (${jsLocks.join(', ')}); they will drift apart.`,
      evidence: { paths: jsLocks },
      remediation: 'Keep one package manager and delete the other lockfiles.',
    }));
  } else {
    checks.push(check({
      id: 'repo.lockfile',
      title: manifests.length ? 'Dependency manifests and lockfiles consistent' : 'No dependency manifests at root',
      status: manifests.length ? 'pass' : 'unknown',
      severity: 'info',
      confidenceClass: manifests.length ? 'confirmed_observation' : 'potential',
      description: manifests.length
        ? `Manifests: ${manifests.join(', ')}${locks.length ? `; lockfiles: ${locks.join(', ')}` : ''}.`
        : 'No known dependency manifest at the repository root (monorepo subpackages are not assessed here).',
      evidence: { paths: [...manifests, ...locks] },
      remediation: 'Keep manifests and their lockfiles committed together.',
    }));
  }

  // package.json parse + unpinned deps
  if (files['package.json'] !== undefined) {
    const pkg = parsePackageJson(files);
    if (!pkg) {
      checks.push(check({
        id: 'repo.manifest.invalid', title: 'Root package.json does not parse', status: 'fail',
        severity: 'high',
        description: 'package.json is not valid JSON.',
        evidence: { paths: ['package.json'] },
        remediation: 'Fix the JSON syntax in package.json.',
      }));
    } else {
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      const unpinned = Object.entries(deps)
        .filter(([, v]) => typeof v === 'string' && (/^(\*|latest|x)$/i.test(v.trim())))
        .map(([k]) => k);
      checks.push(check({
        id: 'repo.manifest.dependencies',
        title: unpinned.length ? 'Unpinned dependencies in package.json' : 'package.json parses; dependencies pinned to ranges',
        status: unpinned.length ? 'warn' : 'pass',
        severity: unpinned.length ? 'medium' : 'info',
        description: unpinned.length
          ? `Dependencies using * / latest: ${unpinned.join(', ')}.`
          : `${Object.keys(deps).length} root dependencies declared, none using * or latest.`,
        evidence: { paths: ['package.json'], data: { dependencyCount: Object.keys(deps).length, unpinned } },
        remediation: 'Pin dependencies to version ranges and rely on the lockfile for exact versions.',
      }));
    }
  }

  // Committed env / secret-like files
  const envFiles = paths.filter((p) => {
    const b = base(p);
    return /^\.env(\..*)?$/i.test(b) && !/\.(example|sample|template|dist)$/i.test(b);
  });
  checks.push(check({
    id: 'repo.secrets.env-committed',
    title: envFiles.length ? 'Environment file committed to the repository' : 'No committed .env files',
    status: envFiles.length ? 'fail' : 'pass',
    severity: envFiles.length ? 'critical' : 'info',
    description: envFiles.length
      ? `Tracked env file(s): ${envFiles.join(', ')}. Anything in them must be treated as exposed.`
      : 'No tracked .env files (example/sample templates excluded).',
    evidence: { paths: envFiles },
    remediation: 'Remove the file from git history, rotate every secret it contained, and gitignore .env.',
  }));

  const secretFiles = paths.filter((p) => {
    const b = base(p);
    return (
      /\.(pem|key|p12|pfx|keystore)$/i.test(b) ||
      /^(id_rsa|id_ed25519|id_ecdsa)(\..*)?$/i.test(b) ||
      /^(credentials|service-account.*)\.json$/i.test(b)
    );
  });
  if (secretFiles.length) {
    checks.push(check({
      id: 'repo.secrets.key-files', title: 'Secret-like key files tracked', status: 'fail',
      severity: 'critical',
      description: `Tracked key/credential file(s): ${secretFiles.join(', ')}. Treat their contents as exposed.`,
      evidence: { paths: secretFiles },
      remediation: 'Remove from git history and rotate the affected keys/credentials.',
    }));
  }

  // Tests
  const testFiles = paths.filter(
    (p) => /(^|\/)(__tests__|tests?|spec|e2e)\//i.test(p) || /\.(test|spec)\.[a-z]+$/i.test(p)
  );
  const pkg = parsePackageJson(files);
  const hasTestScript = Boolean(pkg?.scripts?.test);
  checks.push(check({
    id: 'repo.tests',
    title: testFiles.length ? 'Tests present' : 'No test files found',
    status: testFiles.length ? 'pass' : 'warn',
    severity: testFiles.length ? 'info' : 'medium',
    description: testFiles.length
      ? `${testFiles.length} test file(s) found${hasTestScript ? '; package.json has a test script' : ''}.`
      : `No test/spec files found in the tree${hasTestScript ? ' (a test script exists but no test files were located)' : ''}.`,
    evidence: { paths: testFiles.slice(0, 10), data: { testFileCount: testFiles.length, hasTestScript } },
    remediation: 'Add automated tests and run them in CI.',
  }));

  // Dockerfile
  const dockerfiles = paths.filter((p) => /(^|\/)Dockerfile(\..*)?$/i.test(p));
  checks.push(check({
    id: 'repo.dockerfile',
    title: dockerfiles.length ? 'Dockerfile present' : 'No Dockerfile',
    status: dockerfiles.length ? 'pass' : 'unknown',
    severity: 'info',
    confidenceClass: dockerfiles.length ? 'confirmed_observation' : 'informational',
    description: dockerfiles.length
      ? `Dockerfile(s): ${dockerfiles.slice(0, 5).join(', ')}.`
      : 'No Dockerfile found. Informational only — many projects deploy without one.',
    evidence: { paths: dockerfiles.slice(0, 10) },
    remediation: 'Optional: add a Dockerfile for reproducible deployment.',
  }));

  // .gitignore coverage
  const gitignore = has('.gitignore');
  if (!gitignore) {
    checks.push(check({
      id: 'repo.gitignore.missing', title: 'No .gitignore', status: 'warn', severity: 'medium',
      description: 'No root .gitignore; build output and secrets are easy to commit by accident.',
      evidence: { paths: [] },
      remediation: 'Add a .gitignore covering dependencies, build output, and .env files.',
    }));
  } else {
    const content = files[gitignore];
    if (content === undefined) {
      checks.push(check({
        id: 'repo.gitignore', title: '.gitignore present (content not read)', status: 'unknown',
        severity: 'info', confidenceClass: 'potential',
        description: `${gitignore} exists but was not read, so coverage is unknown.`,
        evidence: { paths: [gitignore] },
        remediation: 'Ensure .gitignore covers dependencies, build output, and .env files.',
      }));
    } else {
      const lines = content.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
      const covers = (needle: string) => lines.some((l) => l.replace(/\/$/, '') === needle || l === `${needle}/`);
      const missing: string[] = [];
      if (!lines.some((l) => /^\.env/.test(l))) missing.push('.env');
      if (has('package.json') && !covers('node_modules')) missing.push('node_modules');
      checks.push(check({
        id: 'repo.gitignore',
        title: missing.length ? `.gitignore does not cover ${missing.join(', ')}` : '.gitignore covers env and dependencies',
        status: missing.length ? 'warn' : 'pass',
        severity: missing.length ? 'medium' : 'info',
        description: missing.length
          ? `${gitignore} has no entry covering: ${missing.join(', ')}.`
          : `${gitignore} covers .env${has('package.json') ? ' and node_modules' : ''}.`,
        evidence: { paths: [gitignore], data: { missing } },
        remediation: 'Add the missing entries to .gitignore.',
      }));
    }
  }

  // Security policy
  const securityPolicy = paths.find((p) => /(^|\/)SECURITY\.md$/i.test(p));
  checks.push(check({
    id: 'repo.security-policy',
    title: securityPolicy ? 'Security policy present' : 'No SECURITY.md',
    status: securityPolicy ? 'pass' : 'warn',
    severity: securityPolicy ? 'info' : 'low',
    description: securityPolicy
      ? `${securityPolicy} documents how to report vulnerabilities.`
      : 'No SECURITY.md; reporters have no documented disclosure path.',
    evidence: { paths: securityPolicy ? [securityPolicy] : [] },
    remediation: 'Add SECURITY.md with a vulnerability reporting contact/process.',
  }));

  // Branch protection (honest unknown without admin permission)
  checks.push(check({
    id: 'repo.branch-protection',
    title:
      input.branchProtection === 'protected'
        ? `Branch '${input.branch}' is protected`
        : input.branchProtection === 'unprotected'
          ? `Branch '${input.branch}' has no protection rules`
          : `Branch protection for '${input.branch}' unknown`,
    status:
      input.branchProtection === 'protected'
        ? 'pass'
        : input.branchProtection === 'unprotected'
          ? 'warn'
          : 'unknown',
    severity: input.branchProtection === 'unprotected' ? 'medium' : 'info',
    confidenceClass: input.branchProtection === 'unknown' ? 'potential' : 'confirmed_observation',
    description:
      input.branchProtection === 'protected'
        ? 'GitHub reports protection rules on this branch.'
        : input.branchProtection === 'unprotected'
          ? 'GitHub reports no protection rules on this branch (direct pushes allowed).'
          : 'Could not read branch protection — this needs admin permission on the repository, so the state is unknown, not assumed.',
    evidence: { paths: [], data: { branch: input.branch, state: input.branchProtection } },
    remediation: 'Protect the default branch (require PR reviews and passing checks) in repository settings.',
  }));

  if (meta.archived) {
    checks.push(check({
      id: 'repo.archived', title: 'Repository is archived', status: 'warn', severity: 'low',
      description: 'GitHub marks this repository as archived (read-only).',
      evidence: { paths: [] },
      remediation: 'Unarchive the repository before expecting changes to land.',
    }));
  }

  return checks;
}

// ─── Website finding → candidate source files ────────────
// Candidates only, labelled with confidence. A tree listing can suggest
// where a fix likely lives; it can never prove it.

const MAPPING_RULES: {
  match: RegExp;
  patterns: { re: RegExp; confidence: 'high' | 'medium' | 'low'; reason: string }[];
}[] = [
  {
    match: /^seo\.(title|meta|social|canonical)/,
    patterns: [
      { re: /(^|\/)index\.html$/i, confidence: 'high', reason: 'HTML entry template usually owns title/meta tags' },
      { re: /(^|\/)(_document|layout|head)\.(tsx?|jsx?|vue|svelte)$/i, confidence: 'medium', reason: 'Layout/head component commonly sets metadata' },
      { re: /(^|\/)(app|pages)\/.*\.(tsx?|jsx?)$/i, confidence: 'low', reason: 'Page component may export metadata' },
    ],
  },
  {
    match: /^sec\.(csp|headers|cookie|transport|mixed-content)/,
    patterns: [
      { re: /(^|\/)(server|app|index|main)\.(ts|js|mjs|cjs)$/i, confidence: 'medium', reason: 'Server entry point is where header middleware is usually registered' },
      { re: /(^|\/)(next\.config\.[a-z]+|vercel\.json|netlify\.toml|_headers|nginx[^/]*\.conf|Caddyfile)$/i, confidence: 'high', reason: 'Hosting/server config commonly declares response headers' },
      { re: /(^|\/)middleware\.(ts|js)$/i, confidence: 'medium', reason: 'Middleware often sets security headers' },
    ],
  },
  {
    match: /^seo\.sitemap/,
    patterns: [
      { re: /(^|\/)sitemap\.(xml|ts|js)$/i, confidence: 'high', reason: 'Existing sitemap generator/file' },
      { re: /(^|\/)(public|static)\//i, confidence: 'low', reason: 'Static assets folder where sitemap.xml is usually served from' },
    ],
  },
  {
    match: /^ecommerce\.product-schema/,
    patterns: [
      { re: /(product|pdp)[^/]*\.(tsx?|jsx?|vue|svelte|html)$/i, confidence: 'medium', reason: 'Product page component likely renders structured data' },
    ],
  },
  {
    match: /^(perf\.|ux\.|content\.|a11y\.)/,
    patterns: [
      { re: /(^|\/)(src|app|pages|components)\//i, confidence: 'low', reason: 'Frontend source tree; exact component needs runtime correlation' },
    ],
  },
];

export function mapFindingsToFiles(
  findings: WebsiteFindingLike[],
  entries: TreeEntry[]
): RepoFindingMapping[] {
  const paths = entries.filter((e) => e.type === 'blob').map((e) => e.path);
  return findings.slice(0, 50).map((f) => {
    const rule = MAPPING_RULES.find((r) => r.match.test(f.ruleId));
    const candidates: RepoFindingMapping['candidates'] = [];
    if (rule) {
      for (const pattern of rule.patterns) {
        for (const path of paths.filter((p) => pattern.re.test(p)).slice(0, 3)) {
          if (!candidates.some((c) => c.path === path)) {
            candidates.push({ path, confidence: pattern.confidence, reason: pattern.reason });
          }
        }
        if (candidates.length >= 5) break;
      }
    }
    return {
      findingId: f.id ?? null,
      ruleId: f.ruleId,
      title: f.title,
      severity: f.severity,
      candidates: candidates.slice(0, 5),
      note: candidates.length
        ? 'Candidate files only — inferred from paths in the tree, not proven to produce this finding.'
        : 'No candidate source file could be inferred from the repository tree for this finding.',
    };
  });
}

// ─── Patch proposals (downloadable diffs, never applied) ─

function newFileDiff(path: string, content: string): string {
  const lines = content.replace(/\n$/, '').split('\n');
  return [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    '',
  ].join('\n');
}

function appendDiff(path: string, existing: string, added: string[]): string {
  const existingLines = existing.replace(/\n$/, '').split('\n');
  const context = existingLines.slice(-3);
  const start = existingLines.length - context.length + 1;
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${start},${context.length} +${start},${context.length + added.length} @@`,
    ...context.map((l) => ` ${l}`),
    ...added.map((l) => `+${l}`),
    '',
  ].join('\n');
}

function insertAfterDiff(
  path: string,
  existing: string,
  anchorRe: RegExp,
  inserted: string[]
): string | null {
  const lines = existing.split('\n');
  const idx = lines.findIndex((l) => anchorRe.test(l));
  if (idx < 0) return null;
  const from = Math.max(0, idx - 1);
  const contextBefore = lines.slice(from, idx + 1);
  const contextAfter = lines.slice(idx + 1, idx + 3);
  const start = from + 1;
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${start},${contextBefore.length + contextAfter.length} +${start},${contextBefore.length + inserted.length + contextAfter.length} @@`,
    ...contextBefore.map((l) => ` ${l}`),
    ...inserted.map((l) => `+${l}`),
    ...contextAfter.map((l) => ` ${l}`),
    '',
  ].join('\n');
}

export function buildProposals(
  input: RepoAnalysisInput,
  checks: RepoCheck[]
): RepoPatchProposal[] {
  const { meta, entries, files, websiteFindings } = input;
  const paths = entries.filter((e) => e.type === 'blob').map((e) => e.path);
  const has = (name: string) => paths.some((p) => p.toLowerCase() === name.toLowerCase());
  const proposals: RepoPatchProposal[] = [];
  const checkById = new Map(checks.map((c) => [c.id, c]));

  // .gitignore create/extend
  const gitignoreCheck = checkById.get('repo.gitignore') ?? checkById.get('repo.gitignore.missing');
  if (gitignoreCheck && gitignoreCheck.status !== 'pass' && gitignoreCheck.status !== 'unknown') {
    const wanted = ['.env', '.env.*', '!.env.example', 'node_modules/', 'dist/', '*.log'];
    if (!has('.gitignore')) {
      proposals.push({
        id: 'add-gitignore',
        title: 'Add a .gitignore',
        description: 'Covers env files, dependencies, build output, and logs.',
        addresses: [gitignoreCheck.id],
        files: ['.gitignore'],
        diff: newFileDiff('.gitignore', wanted.join('\n') + '\n'),
        warnings: ['Review entries against your stack before committing.'],
      });
    } else if (files['.gitignore'] !== undefined) {
      const existing = files['.gitignore'].split('\n').map((l) => l.trim());
      const missing = wanted.filter((w) => !existing.includes(w));
      if (missing.length) {
        proposals.push({
          id: 'extend-gitignore',
          title: 'Extend .gitignore coverage',
          description: `Adds missing entries: ${missing.join(', ')}.`,
          addresses: [gitignoreCheck.id],
          files: ['.gitignore'],
          diff: appendDiff('.gitignore', files['.gitignore'], missing),
          warnings: ['Already-tracked files stay tracked until removed from the index (git rm --cached).'],
        });
      }
    }
  }

  // README skeleton (placeholders, no invented claims)
  if (checkById.get('repo.readme.missing')?.status === 'fail') {
    const content = [
      `# ${meta.repo}`,
      '',
      '<!-- TODO: one or two sentences on what this project is and who it is for. -->',
      '',
      '## Setup',
      '',
      '<!-- TODO: prerequisites and install commands. -->',
      '',
      '## Run',
      '',
      '<!-- TODO: how to start the project locally. -->',
      '',
      '## Test',
      '',
      '<!-- TODO: how to run the test suite. -->',
      '',
    ].join('\n');
    proposals.push({
      id: 'add-readme',
      title: 'Add a README skeleton',
      description: 'Section skeleton with TODO placeholders — fill in real setup/run/test instructions.',
      addresses: ['repo.readme.missing'],
      files: ['README.md'],
      diff: newFileDiff('README.md', content),
      warnings: ['Placeholders only; SiteIQ does not invent project documentation.'],
    });
  }

  // CI workflow when a JS test script exists
  const pkg = parsePackageJson(files);
  if (checkById.get('repo.ci')?.status === 'warn' && pkg?.scripts?.test) {
    const pm = has('pnpm-lock.yaml')
      ? { name: 'pnpm', setup: '      - uses: pnpm/action-setup@v4\n', install: 'pnpm install --frozen-lockfile', test: 'pnpm test' }
      : has('yarn.lock')
        ? { name: 'yarn', setup: '', install: 'yarn install --frozen-lockfile', test: 'yarn test' }
        : { name: 'npm', setup: '', install: 'npm ci', test: 'npm test' };
    const workflow = [
      'name: CI',
      '',
      'on:',
      '  push:',
      `    branches: [${input.branch}]`,
      '  pull_request:',
      '',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      ...(pm.setup ? [pm.setup.trimEnd()] : []),
      '      - uses: actions/setup-node@v4',
      '        with:',
      '          node-version: 22',
      `          cache: ${pm.name}`,
      `      - run: ${pm.install}`,
      `      - run: ${pm.test}`,
      '',
    ].join('\n');
    proposals.push({
      id: 'add-ci-workflow',
      title: 'Add a basic CI workflow',
      description: `Runs install + the existing test script with ${pm.name} on push/PR.`,
      addresses: ['repo.ci'],
      files: ['.github/workflows/ci.yml'],
      diff: newFileDiff('.github/workflows/ci.yml', workflow),
      warnings: ['Adjust Node version and steps to your project; verify the test script passes in CI.'],
    });
  }

  // SECURITY.md template
  if (checkById.get('repo.security-policy')?.status === 'warn') {
    const content = [
      '# Security Policy',
      '',
      '## Reporting a vulnerability',
      '',
      '<!-- TODO: replace with a real reporting address/process before publishing. -->',
      'Please report suspected vulnerabilities privately to the maintainers',
      'instead of opening a public issue. Include steps to reproduce and the',
      'affected version/commit.',
      '',
    ].join('\n');
    proposals.push({
      id: 'add-security-policy',
      title: 'Add a SECURITY.md template',
      description: 'Disclosure-policy template with a TODO for the real reporting contact.',
      addresses: ['repo.security-policy'],
      files: ['SECURITY.md'],
      diff: newFileDiff('SECURITY.md', content),
      warnings: ['Replace the TODO with a monitored contact before committing.'],
    });
  }

  // Meta description / title placeholders in the HTML entry template
  const metaFindings = websiteFindings.filter((f) =>
    /^seo\.(meta-description\.missing|title\.missing|meta\.essentials)$/.test(f.ruleId)
  );
  const indexHtml = paths.find((p) => /(^|\/)index\.html$/i.test(p));
  if (metaFindings.length && indexHtml && files[indexHtml] !== undefined) {
    const html = files[indexHtml];
    const inserted: string[] = [];
    if (!/<title[\s>]/i.test(html)) inserted.push('    <title>TODO: page title</title>');
    if (!/name=["']description["']/i.test(html)) {
      inserted.push('    <meta name="description" content="TODO: describe this page in 120-160 characters." />');
    }
    if (inserted.length) {
      const diff = insertAfterDiff(indexHtml, html, /<head[\s>]/i, inserted);
      if (diff) {
        proposals.push({
          id: 'add-meta-placeholders',
          title: 'Add title/meta description placeholders',
          description: `Inserts placeholder tags into ${indexHtml}; replace TODO text with real copy.`,
          addresses: metaFindings.map((f) => f.ruleId),
          files: [indexHtml],
          diff,
          warnings: [
            'Placeholder copy only — write a real title/description.',
            `${indexHtml} is a candidate file inferred from the tree; confirm it is the served template.`,
          ],
        });
      }
    }
  }

  // Security headers snippet for detected stack
  const headerFindings = websiteFindings.filter((f) => /^sec\.(csp\.missing|headers\.hardening)$/.test(f.ruleId));
  if (headerFindings.length) {
    const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
    const framework = deps.express
      ? 'express'
      : deps.next
        ? 'next'
        : deps.fastify
          ? 'fastify'
          : null;
    const snippet =
      framework === 'express'
        ? [
            '// SiteIQ proposal: register before your routes (requires the helmet package).',
            "// Tune the CSP to your real script/style/connect sources before enforcing;",
            '// start with report-only if unsure.',
            "import helmet from 'helmet';",
            '',
            'app.use(helmet({',
            '  contentSecurityPolicy: {',
            '    directives: {',
            "      defaultSrc: [\"'self'\"],",
            "      scriptSrc: [\"'self'\"],",
            "      styleSrc: [\"'self'\", \"'unsafe-inline'\"],",
            "      imgSrc: [\"'self'\", 'data:'],",
            "      objectSrc: [\"'none'\"],",
            "      frameAncestors: [\"'none'\"],",
            '    },',
            '  },',
            '}));',
            '',
          ].join('\n')
        : [
            '# SiteIQ proposal: response headers to configure on your server/host.',
            '# Tune the CSP to your real script/style/connect sources before enforcing.',
            "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'",
            'X-Content-Type-Options: nosniff',
            'Referrer-Policy: strict-origin-when-cross-origin',
            '',
          ].join('\n');
    const file = framework === 'express' ? 'security-headers.example.js' : 'security-headers.example.txt';
    if (!has(file)) {
      proposals.push({
        id: 'security-headers-snippet',
        title: framework ? `Security headers snippet (${framework})` : 'Security headers snippet',
        description:
          'Example header configuration addressing the observed missing-header findings. ' +
          'It is a new example file, not wired into your server — integrate and tune it manually.',
        addresses: headerFindings.map((f) => f.ruleId),
        files: [file],
        diff: newFileDiff(file, snippet),
        warnings: [
          'A strict CSP can break inline scripts/styles; test in report-only mode first.',
          'This file is not automatically loaded by your app.',
        ],
      });
    }
  }

  return proposals;
}

// ─── File selection + pure analysis orchestration ────────

/** Bounded set of files worth reading for checks/proposals. */
export function selectFilesToRead(entries: TreeEntry[]): string[] {
  const paths = entries
    .filter((e) => e.type === 'blob' && (e.size === null || e.size <= MAX_FILE_BYTES))
    .map((e) => e.path);
  const wanted: string[] = [];
  const add = (p?: string) => {
    if (p && !wanted.includes(p) && wanted.length < MAX_FILES_READ) wanted.push(p);
  };
  add(paths.find((p) => isRoot(p) && /^readme(\.(md|rst|txt))?$/i.test(p)));
  add(paths.find((p) => p === '.gitignore'));
  add(paths.find((p) => p === 'package.json'));
  add(paths.find((p) => /(^|\/)index\.html$/i.test(p)));
  add(paths.find((p) => /(^|\/)SECURITY\.md$/i.test(p)));
  for (const p of paths.filter((x) => isRoot(x) && MANIFESTS[x])) add(p);
  return wanted;
}

export function analyzeRepository(input: RepoAnalysisInput): RepoAnalysisResult {
  const checks = runRepoChecks(input);
  const findingMappings = mapFindingsToFiles(input.websiteFindings, input.entries);
  const proposals = buildProposals(input, checks);

  const checksNotRun: { check: string; reason: string }[] = [
    {
      check: 'Repository code execution (tests/build)',
      reason: 'Repository code is untrusted and is never executed by SiteIQ; run tests in your own CI.',
    },
    {
      check: 'Dependency vulnerability advisories (CVE/GHSA)',
      reason: 'Not queried in this phase; manifests are parsed but no advisory database is consulted.',
    },
    {
      check: 'Pull request creation',
      reason: 'Not built. Proposals are downloadable diffs for human review; SiteIQ never commits or opens PRs.',
    },
  ];
  if (input.treeTruncated) {
    checksNotRun.push({
      check: 'Full tree coverage',
      reason: 'GitHub truncated the recursive tree; checks cover the returned entries only and may miss files.',
    });
  }
  if (input.branchProtection === 'unknown') {
    checksNotRun.push({
      check: 'Branch protection',
      reason: 'Reading protection rules needs admin permission on the repository.',
    });
  }
  if (!input.websiteFindings.length) {
    checksNotRun.push({
      check: 'Website finding → source mapping',
      reason: 'No completed website scan findings for this project yet; run a scan first.',
    });
  }

  return {
    summary: {
      files: input.entries.filter((e) => e.type === 'blob').length,
      checksPass: checks.filter((c) => c.status === 'pass').length,
      checksWarn: checks.filter((c) => c.status === 'warn').length,
      checksFail: checks.filter((c) => c.status === 'fail').length,
      checksUnknown: checks.filter((c) => c.status === 'unknown').length,
      proposals: proposals.length,
      mappedFindings: findingMappings.filter((m) => m.candidates.length > 0).length,
    },
    checks,
    findingMappings,
    proposals,
    scope: {
      branch: input.branch,
      commitSha: input.commitSha,
      treeEntries: input.entries.length,
      treeTruncated: input.treeTruncated,
      filesRead: Object.keys(input.files),
      checksRun: checks.map((c) => c.id),
      checksNotRun,
    },
  };
}
