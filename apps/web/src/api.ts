const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

type ApiResponse<T> = { data: T; pagination?: { page: number; limit: number; total: number; totalPages: number } };

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    ...options,
  });
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(json.error?.message || 'API error'), { code: json.error?.code, status: res.status });
  return json;
}

// ─── Projects ───────────────────────────────────────────

export const api = {
  projects: {
    list: () => request<ApiResponse<Project[]>>('/api/v1/projects'),
    get: (id: string) => request<ApiResponse<Project>>(`/api/v1/projects/${id}`),
    create: (body: { name: string; rootUrl: string }) =>
      request<ApiResponse<Project>>('/api/v1/projects', { method: 'POST', body: JSON.stringify(body) }),
  },
  scans: {
    create: (projectId: string, body?: { targetUrl?: string; config?: Record<string, unknown> }) =>
      request<{ data: { scanId: string } }>(`/api/v1/projects/${projectId}/scans`, {
        method: 'POST',
        body: JSON.stringify(body || {}),
      }),
    get: (id: string) => request<ApiResponse<Scan>>(`/api/v1/scans/${id}`),
    cancel: (id: string) => request<ApiResponse<{ scanId: string }>>(`/api/v1/scans/${id}/cancel`, { method: 'POST' }),
    pages: (id: string, params?: { page?: number; limit?: number; status?: string; search?: string }) => {
      const qs = new URLSearchParams();
      if (params?.page) qs.set('page', String(params.page));
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.status) qs.set('status', params.status);
      if (params?.search) qs.set('search', params.search);
      return request<ApiResponse<Page[]>>(`/api/v1/scans/${id}/pages?${qs}`);
    },
  },
  health: () => request<Health>('/health'),
};

// ─── Types mirrored from @siteiq/shared ─────────────────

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

export interface Scan {
  id: string;
  projectId: string;
  targetUrl: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled';
  config: ScanConfig;
  scannerVersion: string;
  errorCode: string | null;
  errorMessage: string | null;
  cancelRequestedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  stats: ScanStats;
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
  createdAt: string;
}

export interface Health {
  status: 'ok' | 'degraded' | 'error';
  db: string;
  queue: string;
  scannerVersion: string;
  uptime: number;
  timestamp: string;
}
