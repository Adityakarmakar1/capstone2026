import {
  SiteIQNetworkError,
  SiteIQTimeoutError,
  errorFromResponse,
} from './errors.js';
import type {
  AiRun,
  Comparison,
  CreateProjectInput,
  CreateScanInput,
  CreateScanResult,
  Finding,
  FindingStatus,
  FindingsPage,
  FindingsQuery,
  Health,
  ListResult,
  Project,
  RepoAnalysis,
  Repository,
  Scan,
  ScanSummary,
} from './types.js';

/** Minimal structural fetch signature so tests can inject a mock. */
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface SiteIQClientOptions {
  /**
   * API origin, e.g. `http://localhost:4000`. A trailing `/api/v1`
   * is accepted and stripped. Defaults to `http://localhost:4000`.
   */
  baseUrl?: string;
  /** SiteIQ API key (`siq_live_...`) from the dashboard's API Keys page. */
  apiKey?: string;
  /** Per-request timeout in ms. Default 30_000. */
  timeoutMs?: number;
  /** Injectable fetch (tests, non-standard runtimes). Defaults to global fetch. */
  fetch?: FetchLike;
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface WaitForScanOptions extends RequestOptions {
  /** Poll interval in ms. Default 3_000. */
  pollMs?: number;
  /**
   * Overall wait budget in ms (separate from per-request timeout).
   * Default 600_000 (10 minutes, matching the scan total-timeout cap).
   */
  timeoutMs?: number;
  /**
   * Also wait for analysis to leave pending/running after the crawl
   * completes, so scores/findings are ready. Default true.
   */
  waitForAnalysis?: boolean;
  onPoll?: (scan: Scan) => void;
}

const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'canceled']);

function normalizeBaseUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, '');
  if (url.endsWith('/api/v1')) url = url.slice(0, -'/api/v1'.length).replace(/\/+$/, '');
  return url;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class SiteIQClient {
  readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike;

  constructor(options: SiteIQClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? 'http://localhost:4000');
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    const injected = options.fetch;
    this.fetchFn =
      injected ??
      ((input, init) => {
        if (typeof globalThis.fetch !== 'function') {
          return Promise.reject(
            new SiteIQNetworkError('No global fetch available; pass options.fetch to SiteIQClient.')
          );
        }
        return globalThis.fetch(input, init) as ReturnType<FetchLike>;
      });
  }

  private async request<T>(
    method: string,
    path: string,
    opts: RequestOptions & { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<T> {
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onCallerAbort = () => controller.abort(opts.signal?.reason);
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort(opts.signal.reason);
      else opts.signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...opts.headers,
    };
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }

    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers,
        body,
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new SiteIQTimeoutError(
          `SiteIQ API request timed out after ${timeoutMs}ms (${method} ${path})`,
          timeoutMs
        );
      }
      if (opts.signal?.aborted) throw opts.signal.reason ?? err;
      throw new SiteIQNetworkError(
        `Could not reach the SiteIQ API at ${this.baseUrl} (${method} ${path}): ${
          err instanceof Error ? err.message : String(err)
        }`,
        err
      );
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onCallerAbort);
    }

    const text = await response.text().catch(() => '');
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('retry-after'));
      throw errorFromResponse(
        response.status,
        parsed,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
      );
    }
    return parsed as T;
  }

  /** GET /health — readiness (MongoDB + Redis). 503 degraded throws. */
  async health(opts: RequestOptions = {}): Promise<Health> {
    return this.request<Health>('GET', '/health', opts);
  }

  async listProjects(opts: RequestOptions = {}): Promise<ListResult<Project>> {
    return this.request('GET', '/api/v1/projects', opts);
  }

  async createProject(input: CreateProjectInput, opts: RequestOptions = {}): Promise<Project> {
    const res = await this.request<{ data: Project }>('POST', '/api/v1/projects', {
      ...opts,
      body: input,
    });
    return res.data;
  }

  async getProject(projectId: string, opts: RequestOptions = {}): Promise<Project> {
    const res = await this.request<{ data: Project }>(
      'GET',
      `/api/v1/projects/${encodeURIComponent(projectId)}`,
      opts
    );
    return res.data;
  }

  async listScans(projectId: string, opts: RequestOptions = {}): Promise<ListResult<ScanSummary>> {
    return this.request(
      'GET',
      `/api/v1/projects/${encodeURIComponent(projectId)}/scans`,
      opts
    );
  }

  async createScan(
    projectId: string,
    input: CreateScanInput = {},
    opts: RequestOptions = {}
  ): Promise<CreateScanResult> {
    const { idempotencyKey, ...body } = input;
    const res = await this.request<{ data: CreateScanResult }>(
      'POST',
      `/api/v1/projects/${encodeURIComponent(projectId)}/scans`,
      {
        ...opts,
        body,
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      }
    );
    return res.data;
  }

  async getScan(scanId: string, opts: RequestOptions = {}): Promise<Scan> {
    const res = await this.request<{ data: Scan }>(
      'GET',
      `/api/v1/scans/${encodeURIComponent(scanId)}`,
      opts
    );
    return res.data;
  }

  async cancelScan(
    scanId: string,
    opts: RequestOptions = {}
  ): Promise<{ scanId: string; cancelRequestedAt: string }> {
    const res = await this.request<{ data: { scanId: string; cancelRequestedAt: string } }>(
      'POST',
      `/api/v1/scans/${encodeURIComponent(scanId)}/cancel`,
      opts
    );
    return res.data;
  }

  async listFindings(
    scanId: string,
    query: FindingsQuery = {},
    opts: RequestOptions = {}
  ): Promise<FindingsPage> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    const qs = params.toString();
    return this.request(
      'GET',
      `/api/v1/scans/${encodeURIComponent(scanId)}/findings${qs ? `?${qs}` : ''}`,
      opts
    );
  }

  async updateFinding(
    findingId: string,
    input: { status: FindingStatus; ignoreReason?: string },
    opts: RequestOptions = {}
  ): Promise<Finding> {
    const res = await this.request<{ data: Finding }>(
      'PATCH',
      `/api/v1/findings/${encodeURIComponent(findingId)}`,
      { ...opts, body: input }
    );
    return res.data;
  }

  async createComparison(
    projectId: string,
    input: { baselineScanId: string; targetScanId: string },
    opts: RequestOptions = {}
  ): Promise<Comparison> {
    const res = await this.request<{ data: Comparison }>(
      'POST',
      `/api/v1/projects/${encodeURIComponent(projectId)}/comparisons`,
      { ...opts, body: input }
    );
    return res.data;
  }

  async listComparisons(
    projectId: string,
    opts: RequestOptions = {}
  ): Promise<ListResult<Comparison>> {
    return this.request(
      'GET',
      `/api/v1/projects/${encodeURIComponent(projectId)}/comparisons`,
      opts
    );
  }

  async getComparison(comparisonId: string, opts: RequestOptions = {}): Promise<Comparison> {
    const res = await this.request<{ data: Comparison }>(
      'GET',
      `/api/v1/comparisons/${encodeURIComponent(comparisonId)}`,
      opts
    );
    return res.data;
  }

  /**
   * Evidence-only AI explanation for one finding (Phase 4). Throws a
   * SiteIQError with code AI_NOT_CONFIGURED (503) when the server has
   * no SITEIQ_AI_API_KEY; the stored run is on `error.data`.
   */
  async explainFinding(
    findingId: string,
    input: { forceRefresh?: boolean } = {},
    opts: RequestOptions = {}
  ): Promise<AiRun> {
    const res = await this.request<{ data: AiRun }>(
      'POST',
      `/api/v1/findings/${encodeURIComponent(findingId)}/explain`,
      { ...opts, body: input }
    );
    return res.data;
  }

  /** Latest stored explanation for a finding, or null if none exists. */
  async getExplanation(findingId: string, opts: RequestOptions = {}): Promise<AiRun | null> {
    const res = await this.request<{ data: AiRun | null }>(
      'GET',
      `/api/v1/findings/${encodeURIComponent(findingId)}/explanation`,
      opts
    );
    return res.data;
  }

  /** Connected GitHub repository for a project, or null. */
  async getRepository(projectId: string, opts: RequestOptions = {}): Promise<Repository | null> {
    const res = await this.request<{ data: Repository | null }>(
      'GET',
      `/api/v1/projects/${encodeURIComponent(projectId)}/repository`,
      opts
    );
    return res.data;
  }

  /**
   * Run the read-only GitHub repository analysis (Phase 6). Connecting
   * a repository stores a credential and needs a dashboard session,
   * so it is deliberately not part of the API-key SDK surface.
   */
  async analyzeRepository(
    projectId: string,
    input: { branch?: string } = {},
    opts: RequestOptions = {}
  ): Promise<RepoAnalysis> {
    const res = await this.request<{ data: RepoAnalysis }>(
      'POST',
      `/api/v1/projects/${encodeURIComponent(projectId)}/repository/analyze`,
      { ...opts, body: input }
    );
    return res.data;
  }

  async listRepoAnalyses(
    projectId: string,
    opts: RequestOptions = {}
  ): Promise<ListResult<RepoAnalysis>> {
    return this.request(
      'GET',
      `/api/v1/projects/${encodeURIComponent(projectId)}/repository/analyses`,
      opts
    );
  }

  async getRepoAnalysis(
    projectId: string,
    analysisId: string,
    opts: RequestOptions = {}
  ): Promise<RepoAnalysis> {
    const res = await this.request<{ data: RepoAnalysis }>(
      'GET',
      `/api/v1/projects/${encodeURIComponent(projectId)}/repository/analyses/${encodeURIComponent(analysisId)}`,
      opts
    );
    return res.data;
  }

  /**
   * Poll a scan until the crawl reaches a terminal state (and, by
   * default, analysis finishes). Resolves with the final scan even
   * when it failed/was canceled — inspect `scan.status`. Throws
   * SiteIQTimeoutError (with `lastScan`) when the budget runs out.
   */
  async waitForScan(scanId: string, options: WaitForScanOptions = {}): Promise<Scan> {
    const pollMs = options.pollMs ?? 3_000;
    const budgetMs = options.timeoutMs ?? 600_000;
    const waitForAnalysis = options.waitForAnalysis ?? true;
    const deadline = Date.now() + budgetMs;
    let last: Scan | undefined;

    for (;;) {
      last = await this.getScan(scanId, { signal: options.signal });
      options.onPoll?.(last);
      const crawlDone = TERMINAL.has(last.status);
      const analysisDone =
        !waitForAnalysis ||
        last.status !== 'completed' ||
        last.analysisStatus === 'completed' ||
        last.analysisStatus === 'failed' ||
        last.analysisStatus === null;
      if (crawlDone && analysisDone) return last;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new SiteIQTimeoutError(
          `Scan ${scanId} did not finish within ${budgetMs}ms (last status: ${last.status}, analysis: ${last.analysisStatus ?? 'n/a'})`,
          budgetMs,
          last
        );
      }
      await sleep(Math.min(pollMs, remaining), options.signal);
    }
  }
}
