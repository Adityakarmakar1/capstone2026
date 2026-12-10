const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

type ApiResponse<T> = {
  data: T;
  pagination?: { page: number; limit: number; total: number; totalPages: number };
};

type FindingsResponse = ApiResponse<Finding[]> & {
  summary: FindingsSummary;
};

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    ...options,
  });
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(json.error?.message || 'API error'), { code: json.error?.code, status: res.status });
  return json;
}

// ─── API Client ──────────────────────────────────────────

export const api = {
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
  rules: {
    list: () => request<ApiResponse<RuleMetadata[]>>('/api/v1/rules'),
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
