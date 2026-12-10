/**
 * Wire types for the SiteIQ API, mirrored from the API DTOs.
 * The SDK is intentionally dependency-free, so these are plain
 * structural types rather than imports from @siteiq/shared.
 */

export type ScanStatus = 'queued' | 'running' | 'completed' | 'failed' | 'canceled';
export type AnalysisStatus = 'pending' | 'running' | 'completed' | 'failed';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type Category =
  | 'seo'
  | 'accessibility'
  | 'performance'
  | 'security'
  | 'ux'
  | 'content'
  | 'ecommerce';
export type FindingStatus = 'open' | 'fixed' | 'ignored';
export type ConfidenceClass =
  | 'confirmed_observation'
  | 'strong_evidence'
  | 'potential'
  | 'informational';
export type ComparisonVerdict = 'improved' | 'regressed' | 'mixed' | 'no_change';

export interface Health {
  status: 'ok' | 'degraded';
  db: string;
  queue: string;
  queueDriver: string;
  scannerVersion: string;
  uptime: number;
  timestamp: string;
}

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

export interface CreateProjectInput {
  name: string;
  rootUrl: string;
}

export interface ScanConfig {
  maxPages?: number;
  navigationTimeoutMs?: number;
  totalTimeoutMs?: number;
  concurrency?: number;
  queryStringPolicy?: 'sorted_capped' | 'strip' | 'keep';
  maxQueryVariantsPerPath?: number;
  respectRobotsTxt?: boolean;
  externalMetrics?: boolean;
  assessmentMode?: 'external';
}

export interface ScanScores {
  overall: number;
  byCategory: Record<string, number>;
  countsBySeverity: Record<string, number>;
  totalFindings: number;
}

export interface ScanStats {
  pagesCrawled: number;
  pagesQueued: number;
  pagesFailed: number;
  pagesSkipped: number;
  terminatedBy?: string | null;
  events?: Array<{ type: string; message: string; timestamp: string; data?: Record<string, unknown> }>;
}

export interface ScanSummary {
  id: string;
  projectId: string;
  targetUrl: string;
  status: ScanStatus;
  analysisStatus: AnalysisStatus | null;
  scores: ScanScores | null;
  stats: ScanStats;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface ScanScope {
  assessmentMode: string;
  targetUrl: string;
  pagesCrawled: number;
  pagesFailed: number;
  pagesSkipped: number;
  observationTypes: string[];
  checksRun: string[];
  checksNotRun: Array<{ check: string; reason: string }>;
  externalMetricsSource: string | null;
}

export interface Scan extends Omit<ScanSummary, 'stats'> {
  analyzerVersion: string | null;
  analyzedAt: string | null;
  config: Required<ScanConfig> & Record<string, unknown>;
  scannerVersion: string;
  errorCode: string | null;
  errorMessage: string | null;
  cancelRequestedAt: string | null;
  stats: ScanStats;
  scope: ScanScope;
  externalMetrics: Record<string, unknown> | null;
  updatedAt: string;
}

export interface CreateScanInput {
  /** Defaults to the project's root URL when omitted. */
  targetUrl?: string;
  config?: ScanConfig;
  /**
   * Safe-retry key (max 128 chars): the same key + same body replays the
   * original scan instead of creating a duplicate; same key + different
   * body is a 409 IDEMPOTENCY_CONFLICT.
   */
  idempotencyKey?: string;
}

export interface CreateScanResult {
  scanId: string;
  /** True when an Idempotency-Key replay returned the original scan. */
  replayed?: boolean;
}

export interface Finding {
  id: string;
  scanId: string;
  projectId: string;
  ruleId: string;
  category: Category;
  severity: Severity;
  confidence: number;
  confidenceClass: ConfidenceClass;
  owasp: { wstg?: string[]; asvs?: string[] } | null;
  title: string;
  description: string;
  evidence: Record<string, unknown>;
  fix: { summary: string; docsUrl?: string; codeExample?: string };
  affectedPages: Array<{ pageId: string; url: string; evidence?: Record<string, unknown> }>;
  affectedCount: number;
  analyzerVersion: string;
  status: FindingStatus;
  ignoreReason: string | null;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface FindingsQuery {
  category?: Category;
  severity?: Severity;
  status?: FindingStatus;
  ruleId?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface FindingsPage {
  data: Finding[];
  summary: {
    scores: ScanScores | null;
    analysisStatus: AnalysisStatus | null;
    analyzerVersion: string | null;
    analyzedAt: string | null;
    countsByCategory: Record<string, number>;
    countsBySeverity: Record<string, number>;
    countsByStatus: Record<string, number>;
  };
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface ComparisonFindingSnapshot {
  fingerprint: string;
  ruleId: string;
  category: string;
  severity: Severity;
  title: string;
  status: FindingStatus;
  affectedCount: number;
  affectedPages: Array<{ pageId: string; url: string }>;
  [key: string]: unknown;
}

export interface Comparison {
  id: string;
  projectId: string;
  baselineScanId: string;
  targetScanId: string;
  baseline: Record<string, unknown> | null;
  target: Record<string, unknown> | null;
  verdict: ComparisonVerdict;
  summary: Record<string, unknown>;
  scoreDeltas: Record<string, unknown>;
  warnings: Array<{ code: string; message: string }>;
  groups?: {
    resolved: ComparisonFindingSnapshot[];
    new: ComparisonFindingSnapshot[];
    persisting: Array<Record<string, unknown>>;
    escalated: Array<Record<string, unknown>>;
    deEscalated: Array<Record<string, unknown>>;
    [key: string]: unknown;
  };
  createdAt: string;
  updatedAt: string;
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
  scanId: string;
  projectId: string;
  provider: string;
  model: string;
  promptVersion: string;
  inputHash: string;
  evidenceRefs: string[];
  status: 'success' | 'failed' | 'not_configured';
  explanation: AiExplanation | null;
  usage: Record<string, unknown> | null;
  latencyMs: number | null;
  errorMessage: string | null;
  cached: boolean;
  generatedAt: string | null;
}

export interface Repository {
  id: string;
  projectId: string;
  owner: string;
  repo: string;
  htmlUrl: string;
  defaultBranch: string;
  branch: string;
  visibility: string;
  hasToken: boolean;
  tokenEncryptionConfigured: boolean;
  lastAnalyzedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RepoAnalysis {
  id: string;
  repositoryId: string;
  projectId: string;
  owner: string;
  repo: string;
  branch: string;
  commitSha: string | null;
  status: string;
  summary: Record<string, unknown>;
  scope: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  checks?: Array<Record<string, unknown>>;
  findingMappings?: Array<Record<string, unknown>>;
  proposals?: Array<Record<string, unknown>>;
  createdAt: string;
  updatedAt: string;
}

export interface ListResult<T> {
  data: T[];
  total: number;
}
