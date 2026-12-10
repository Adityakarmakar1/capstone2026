const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

type ApiResponse<T> = {
  data: T;
  pagination?: { page: number; limit: number; total: number; totalPages: number };
};

type FindingsResponse = ApiResponse<Finding[]> & {
  summary: FindingsSummary;
};

const TOKEN_KEY = 'siteiq_token';

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = tokenStore.get();
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token && path.startsWith('/api/') ? { Authorization: `Bearer ${token}` } : {}),
      ...options?.headers,
    },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Session expired/invalid: drop the token and return to login.
    if (res.status === 401 && !path.startsWith('/api/v1/auth/')) {
      tokenStore.clear();
      if (window.location.pathname !== '/login') window.location.assign('/login');
    }
    throw Object.assign(new Error(json.error?.message || 'API error'), { code: json.error?.code, status: res.status });
  }
  return json;
}

// ─── API Client ──────────────────────────────────────────

export const api = {
  auth: {
    register: (body: { email: string; password: string }) =>
      request<ApiResponse<AuthSession>>('/api/v1/auth/register', { method: 'POST', body: JSON.stringify(body) }),
    login: (body: { email: string; password: string }) =>
      request<ApiResponse<AuthSession>>('/api/v1/auth/login', { method: 'POST', body: JSON.stringify(body) }),
    me: () => request<ApiResponse<AuthUser>>('/api/v1/auth/me'),
    logout: () => request<ApiResponse<{ loggedOut: boolean }>>('/api/v1/auth/logout', { method: 'POST' }),
  },
  apiKeys: {
    list: () => request<ApiResponse<ApiKeyInfo[]>>('/api/v1/api-keys'),
    create: (body: { name: string; scopes: ('read' | 'write')[]; projectId?: string | null }) =>
      request<ApiResponse<ApiKeyInfo & { key: string }>>('/api/v1/api-keys', { method: 'POST', body: JSON.stringify(body) }),
    revoke: (id: string) =>
      request<ApiResponse<ApiKeyInfo>>(`/api/v1/api-keys/${id}`, { method: 'DELETE' }),
  },
  projects: {
    list: () => request<ApiResponse<Project[]>>('/api/v1/projects'),
    get: (id: string) => request<ApiResponse<Project>>(`/api/v1/projects/${id}`),
    create: (body: { name: string; rootUrl: string }) =>
      request<ApiResponse<Project>>('/api/v1/projects', { method: 'POST', body: JSON.stringify(body) }),
    scans: (projectId: string) => request<ApiResponse<Scan[]>>(`/api/v1/projects/${projectId}/scans`),
  },
  scans: {
    create: (projectId: string, body?: { targetUrl?: string; config?: Record<string, unknown> }) =>
      request<{ data: { scanId: string } }>(`/api/v1/projects/${projectId}/scans`, {
        method: 'POST',
        body: JSON.stringify(body || {}),
      }),
    get: (id: string) => request<ApiResponse<Scan>>(`/api/v1/scans/${id}`),
    cancel: (id: string) => request<ApiResponse<{ scanId: string }>>(`/api/v1/scans/${id}/cancel`, { method: 'POST' }),
    analyze: (id: string) =>
      request<ApiResponse<{ scanId: string; analysisStatus: string }>>(`/api/v1/scans/${id}/analyze`, { method: 'POST' }),
    pages: (id: string, params?: { page?: number; limit?: number; status?: string; search?: string }) => {
      const qs = new URLSearchParams();
      if (params?.page) qs.set('page', String(params.page));
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.status) qs.set('status', params.status);
      if (params?.search) qs.set('search', params.search);
      return request<ApiResponse<Page[]>>(`/api/v1/scans/${id}/pages?${qs}`);
    },
    findings: (
      id: string,
      params?: { page?: number; limit?: number; category?: string; severity?: string; status?: string; search?: string }
    ) => {
      const qs = new URLSearchParams();
      if (params?.page) qs.set('page', String(params.page));
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.category) qs.set('category', params.category);
      if (params?.severity) qs.set('severity', params.severity);
      if (params?.status) qs.set('status', params.status);
      if (params?.search) qs.set('search', params.search);
      return request<FindingsResponse>(`/api/v1/scans/${id}/findings?${qs}`);
    },
  },
  findings: {
    update: (id: string, body: { status: 'open' | 'fixed' | 'ignored'; ignoreReason?: string }) =>
      request<{ data: Finding; scores: ScanScores }>(`/api/v1/findings/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
  },
  comparisons: {
    create: (projectId: string, body: { baselineScanId: string; targetScanId: string }) =>
      request<ApiResponse<Comparison>>(`/api/v1/projects/${projectId}/comparisons`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    list: (projectId: string) =>
      request<ApiResponse<Comparison[]>>(`/api/v1/projects/${projectId}/comparisons`),
    get: (id: string) => request<ApiResponse<Comparison>>(`/api/v1/comparisons/${id}`),
  },
  ai: {
    status: () => request<ApiResponse<AiStatus>>('/api/v1/ai/status'),
    explain: (findingId: string, forceRefresh = false) =>
      request<ApiResponse<AiRun>>(`/api/v1/findings/${findingId}/explain`, {
        method: 'POST',
        body: JSON.stringify({ forceRefresh }),
      }),
    explanation: (findingId: string) =>
      request<{ data: AiRun | null; ai: AiStatus }>(`/api/v1/findings/${findingId}/explanation`),
  },
  rules: {
    list: () => request<ApiResponse<RuleMetadata[]>>('/api/v1/rules'),
  },
  repository: {
    get: (projectId: string) =>
      request<{ data: RepositoryInfo | null; tokenEncryptionConfigured: boolean }>(
        `/api/v1/projects/${projectId}/repository`
      ),
    connect: (projectId: string, body: { repository: string; branch?: string; token?: string }) =>
      request<ApiResponse<RepositoryInfo>>(`/api/v1/projects/${projectId}/repository`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    disconnect: (projectId: string) =>
      request<ApiResponse<{ disconnected: boolean }>>(`/api/v1/projects/${projectId}/repository`, {
        method: 'DELETE',
      }),
    analyze: (projectId: string, branch?: string) =>
      request<ApiResponse<RepoAnalysis>>(`/api/v1/projects/${projectId}/repository/analyze`, {
        method: 'POST',
        body: JSON.stringify(branch ? { branch } : {}),
      }),
    analyses: (projectId: string) =>
      request<ApiResponse<RepoAnalysis[]>>(`/api/v1/projects/${projectId}/repository/analyses`),
    analysis: (projectId: string, analysisId: string) =>
      request<ApiResponse<RepoAnalysis>>(
        `/api/v1/projects/${projectId}/repository/analyses/${analysisId}`
      ),
    /** Download a proposal .patch (auth header required, so fetch as blob). */
    downloadProposal: async (projectId: string, analysisId: string, proposalId: string) => {
      const token = tokenStore.get();
      const res = await fetch(
        `${API_BASE}/api/v1/projects/${projectId}/repository/analyses/${analysisId}/proposals/${proposalId}/download`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      if (!res.ok) throw new Error('Failed to download proposal');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `siteiq-${proposalId}.patch`;
      a.click();
      URL.revokeObjectURL(url);
    },
  },
  health: () => request<Health>('/health'),
};

// ─── Types ───────────────────────────────────────────────

export interface Project {
  id: string;
  name: string;
  rootUrl: string;
  userId: string;
  lastScanId: string | null;
  lastScanStatus: string | null;
  lastScanAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScanConfig {
  maxPages: number;
  navigationTimeoutMs: number;
  totalTimeoutMs: number;
  concurrency: number;
  queryStringPolicy: string;
  respectRobotsTxt: boolean;
  externalMetrics?: boolean;
  assessmentMode: string;
}

export interface ScanStats {
  pagesCrawled: number;
  pagesQueued: number;
  pagesFailed: number;
  pagesSkipped: number;
  terminatedBy: string | null;
  events: { type: string; message: string; timestamp: string }[];
}

export interface ScanScores {
  overall: number;
  byCategory: Record<string, number>;
  countsBySeverity: Record<string, number>;
  totalFindings: number;
}

export interface ScanScope {
  assessmentMode: string;
  targetUrl: string;
  pagesCrawled: number;
  pagesFailed: number;
  pagesSkipped: number;
  observationTypes: string[];
  checksRun: string[];
  checksNotRun: { check: string; reason: string }[];
  externalMetricsSource: string | null;
}

export interface ExternalMetrics {
  source: string;
  strategy: string;
  fetchedAt: string;
  lab: { source?: string; scores?: Record<string, number | null>; metrics?: Record<string, number | null> } | null;
  field: { source?: string; overallCategory?: string | null; metrics?: Record<string, { percentile: number | null; category: string | null }> } | null;
  error?: string | null;
}

export interface Scan {
  id: string;
  projectId: string;
  targetUrl: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled';
  analysisStatus?: 'pending' | 'running' | 'completed' | 'failed' | null;
  analyzerVersion?: string | null;
  analyzedAt?: string | null;
  scores?: ScanScores | null;
  config: ScanConfig;
  scannerVersion: string;
  errorCode: string | null;
  errorMessage: string | null;
  cancelRequestedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  stats: ScanStats;
  scope?: ScanScope | null;
  externalMetrics?: ExternalMetrics | null;
  createdAt: string;
  updatedAt: string;
}

export interface Page {
  id: string;
  scanId: string;
  url: string;
  finalUrl: string | null;
  statusCode: number | null;
  status: 'ok' | 'error' | 'skipped';
  errorCode: string | null;
  depth: number;
  discoveredFrom: string | null;
  loadMs: number | null;
  extractorErrors?: { extractor: string; message: string }[];
  createdAt: string;
}

export interface FindingEvidence {
  observationId?: string;
  type?: string;
  excerpt?: string;
  selector?: string;
  data?: Record<string, unknown>;
}

export interface FindingFix {
  summary: string;
  docsUrl?: string;
  codeExample?: string;
}

export interface AffectedPageRef {
  pageId: string;
  url: string;
  evidence?: FindingEvidence;
}

export interface Finding {
  id: string;
  scanId: string;
  projectId: string;
  ruleId: string;
  category: 'seo' | 'accessibility' | 'performance' | 'security' | 'ux' | 'content' | 'ecommerce';
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  confidence: number;
  confidenceClass?: string;
  owasp?: { wstg?: string[]; asvs?: string[] } | null;
  title: string;
  description: string;
  evidence: FindingEvidence;
  fix: FindingFix;
  affectedPages: AffectedPageRef[];
  affectedCount: number;
  analyzerVersion: string;
  status: 'open' | 'fixed' | 'ignored';
  ignoreReason: string | null;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface FindingsSummary {
  scores: ScanScores | null;
  analysisStatus: string | null;
  analyzerVersion: string | null;
  analyzedAt: string | null;
  countsByCategory: Record<string, number>;
  countsBySeverity: Record<string, number>;
  countsByStatus: Record<string, number>;
}

export interface RuleMetadata {
  id: string;
  name: string;
  category: string;
  defaultSeverity: string;
  rationale: string;
  remediation: string;
  docsUrl?: string;
  codeExample?: string;
  owasp?: { wstg?: string[]; asvs?: string[] };
}

export interface Health {
  status: 'ok' | 'degraded' | 'error';
  db: string;
  queue: string;
  scannerVersion: string;
  uptime: number;
  timestamp: string;
}

// ─── Before/After Comparison (Phase 7) ───────────────────

export type ComparisonVerdict = 'improved' | 'regressed' | 'mixed' | 'no_change';

export interface ComparisonWarning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ComparisonGroupCounts {
  total: number;
  byCategory: Record<string, number>;
  bySeverity: Record<string, number>;
}

export interface ComparisonSummary {
  baselineTotal: number;
  targetTotal: number;
  resolved: ComparisonGroupCounts;
  new: ComparisonGroupCounts;
  persisting: ComparisonGroupCounts;
  escalated: ComparisonGroupCounts;
  deEscalated: ComparisonGroupCounts;
  improvementWeight: number;
  regressionWeight: number;
  coverageReduced: boolean;
  reliable: boolean;
}

export interface ComparisonFindingSnapshot {
  fingerprint: string;
  ruleId: string;
  category: string;
  severity: string;
  title: string;
  status: string | null;
  affectedCount: number;
  affectedPages: { url: string }[];
  evidence?: FindingEvidence;
}

export interface PersistingComparisonFinding {
  fingerprint: string;
  ruleId: string;
  category: string;
  title: string;
  baseline: ComparisonFindingSnapshot;
  target: ComparisonFindingSnapshot;
  severityChange: 'escalated' | 'de_escalated' | null;
  affectedCountDelta: number;
}

export interface ComparisonScanSummary {
  id: string;
  targetUrl: string;
  status: string;
  analysisStatus: string | null;
  scannerVersion: string;
  analyzerVersion: string | null;
  scores: ScanScores | null;
  pagesCrawled: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface Comparison {
  id: string;
  projectId: string;
  baselineScanId: string;
  targetScanId: string;
  baseline: ComparisonScanSummary | null;
  target: ComparisonScanSummary | null;
  verdict: ComparisonVerdict;
  summary: ComparisonSummary;
  scoreDeltas: {
    overall: number | null;
    byCategory: Record<string, number | null>;
    baseline: ScanScores | null;
    target: ScanScores | null;
  };
  warnings: ComparisonWarning[];
  groups?: {
    resolved: ComparisonFindingSnapshot[];
    new: ComparisonFindingSnapshot[];
    persisting: PersistingComparisonFinding[];
    escalated: PersistingComparisonFinding[];
    deEscalated: PersistingComparisonFinding[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface AiStatus {
  configured: boolean;
  provider: string;
  model: string;
  promptVersion: string;
  requiredEnv: string[];
  optionalEnv: string[];
}

export interface AiExplanation {
  summary: string;
  whyItMatters: string;
  howToFix: string[];
  evidenceRefs: string[];
  caveats: string[];
}

export interface AiRun {
  id: string;
  findingId: string;
  provider: string;
  model: string;
  promptVersion: string;
  status: 'success' | 'failed' | 'not_configured';
  explanation: AiExplanation | null;
  errorMessage: string | null;
  cached: boolean;
  generatedAt: string | null;
}

// ─── Auth + API keys (Phase 8) ───────────────────────────

export interface AuthUser {
  id: string;
  email: string;
  authMethod?: 'jwt' | 'api_key' | 'dev';
  scopes?: string[] | null;
}

export interface AuthSession {
  token: string;
  user: AuthUser;
  claimedDevData?: boolean;
}

export interface ApiKeyInfo {
  id: string;
  name: string;
  prefix: string;
  scopes: ('read' | 'write')[];
  projectId: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string | null;
}


// ─── GitHub Developer Agent (Phase 6) ────────────────────

export interface RepositoryInfo {
  id: string;
  projectId: string;
  owner: string;
  repo: string;
  htmlUrl: string;
  defaultBranch: string;
  branch: string;
  visibility: 'public' | 'private';
  hasToken: boolean;
  tokenEncryptionConfigured: boolean;
  lastAnalyzedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RepoCheck {
  id: string;
  title: string;
  status: 'pass' | 'warn' | 'fail' | 'unknown';
  severity: string;
  confidence: number;
  confidenceClass: string;
  description: string;
  evidence: { paths: string[]; data?: Record<string, unknown> };
  remediation: string;
}

export interface RepoFindingMapping {
  findingId: string | null;
  ruleId: string;
  title: string;
  severity: string;
  candidates: { path: string; confidence: 'high' | 'medium' | 'low'; reason: string }[];
  note: string;
}

export interface RepoPatchProposal {
  id: string;
  title: string;
  description: string;
  addresses: string[];
  files: string[];
  diff: string;
  warnings: string[];
}

export interface RepoAnalysis {
  id: string;
  repositoryId: string;
  projectId: string;
  owner: string;
  repo: string;
  branch: string;
  commitSha: string | null;
  status: 'completed' | 'failed';
  summary: {
    files?: number;
    checksPass?: number;
    checksWarn?: number;
    checksFail?: number;
    checksUnknown?: number;
    proposals?: number;
    mappedFindings?: number;
  };
  scope: {
    branch?: string;
    commitSha?: string | null;
    treeEntries?: number;
    treeTruncated?: boolean;
    filesRead?: string[];
    checksRun?: string[];
    checksNotRun?: { check: string; reason: string }[];
    rateLimit?: { limit: number | null; remaining: number | null; resetAt: string | null } | null;
  };
  checks?: RepoCheck[];
  findingMappings?: RepoFindingMapping[];
  proposals?: RepoPatchProposal[];
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}
