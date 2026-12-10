import { z } from 'zod';
import {
  ScanStatus,
  PageStatus,
  AssessmentMode,
  ObservationType,
  QueryStringPolicy,
  Severity,
  Category,
  FindingStatus,
  AnalysisStatus,
  ConfidenceClass,
  ComparisonVerdict,
} from './enums.js';

// ─── Common ──────────────────────────────────────────────

export const idSchema = z.string().min(1);

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// ─── Project ─────────────────────────────────────────────

export const createProjectSchema = z.object({
  name: z
    .string()
    .min(1, 'Project name is required')
    .max(200, 'Project name too long')
    .trim(),
  rootUrl: z
    .string()
    .url('Must be a valid URL')
    .refine(
      (url) => {
        try {
          const parsed = new URL(url);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: 'Only http and https URLs are allowed' }
    ),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const projectResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  rootUrl: z.string(),
  userId: z.string(),
  lastScanId: z.string().nullable().optional(),
  lastScanStatus: z.nativeEnum(ScanStatus).nullable().optional(),
  lastScanAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ProjectResponse = z.infer<typeof projectResponseSchema>;

// ─── Scan Config ─────────────────────────────────────────

export const scanConfigSchema = z
  .object({
    maxPages: z.number().int().min(1).max(100).default(25),
    navigationTimeoutMs: z.number().int().min(5000).max(60000).default(20000),
    totalTimeoutMs: z.number().int().min(30000).max(600000).default(300000),
    concurrency: z.number().int().min(1).max(4).default(2),
    queryStringPolicy: z
      .nativeEnum(QueryStringPolicy)
      .default(QueryStringPolicy.SORTED_CAPPED),
    maxQueryVariantsPerPath: z.number().int().min(1).max(10).default(3),
    respectRobotsTxt: z.boolean().default(true),
    externalMetrics: z.boolean().default(false),
    assessmentMode: z
      .nativeEnum(AssessmentMode)
      .default(AssessmentMode.EXTERNAL),
  })
  .strict();

export type ScanConfig = z.infer<typeof scanConfigSchema>;

export const createScanSchema = z
  .object({
    targetUrl: z
      .string()
      .url('Must be a valid URL')
      .optional(),
    config: scanConfigSchema.partial().optional(),
  })
  .strict();

export type CreateScanInput = z.infer<typeof createScanSchema>;

// ─── Scan Response ───────────────────────────────────────

export const scanStatsSchema = z.object({
  pagesCrawled: z.number().default(0),
  pagesQueued: z.number().default(0),
  pagesFailed: z.number().default(0),
  pagesSkipped: z.number().default(0),
  terminatedBy: z.string().nullable().optional(),
  events: z.array(z.object({
    type: z.string(),
    message: z.string(),
    timestamp: z.string(),
    data: z.record(z.unknown()).optional(),
  })).default([]),
});

export type ScanStats = z.infer<typeof scanStatsSchema>;

export const scanScoresSchema = z.object({
  overall: z.number().min(0).max(100),
  byCategory: z.record(z.number().min(0).max(100)).default({}),
  countsBySeverity: z.record(z.number().int().min(0)).default({}),
  totalFindings: z.number().int().min(0).default(0),
});

export type ScanScores = z.infer<typeof scanScoresSchema>;

export const scanScopeSchema = z.object({
  assessmentMode: z.string(),
  targetUrl: z.string(),
  pagesCrawled: z.number(),
  pagesFailed: z.number(),
  pagesSkipped: z.number(),
  observationTypes: z.array(z.string()),
  checksRun: z.array(z.string()),
  checksNotRun: z.array(z.object({ check: z.string(), reason: z.string() })),
  externalMetricsSource: z.string().nullable(),
});

export type ScanScope = z.infer<typeof scanScopeSchema>;

export const externalMetricsSchema = z.object({
  source: z.string(),
  strategy: z.string(),
  fetchedAt: z.string(),
  lab: z.record(z.unknown()).nullable(),
  field: z.record(z.unknown()).nullable(),
  error: z.string().nullable().optional(),
});

export type ExternalMetrics = z.infer<typeof externalMetricsSchema>;

export const scanResponseSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  targetUrl: z.string(),
  status: z.nativeEnum(ScanStatus),
  analysisStatus: z.nativeEnum(AnalysisStatus).nullable().optional(),
  analyzerVersion: z.string().nullable().optional(),
  analyzedAt: z.string().nullable().optional(),
  scores: scanScoresSchema.nullable().optional(),
  config: scanConfigSchema,
  scannerVersion: z.string(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  cancelRequestedAt: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  finishedAt: z.string().nullable().optional(),
  stats: scanStatsSchema,
  scope: scanScopeSchema.nullable().optional(),
  externalMetrics: externalMetricsSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ScanResponse = z.infer<typeof scanResponseSchema>;

// ─── Page Response ───────────────────────────────────────

export const pageResponseSchema = z.object({
  id: z.string(),
  scanId: z.string(),
  url: z.string(),
  finalUrl: z.string().nullable().optional(),
  statusCode: z.number().nullable().optional(),
  status: z.nativeEnum(PageStatus),
  errorCode: z.string().nullable().optional(),
  depth: z.number(),
  discoveredFrom: z.string().nullable().optional(),
  loadMs: z.number().nullable().optional(),
  extractorErrors: z.array(z.object({
    extractor: z.string(),
    message: z.string(),
  })).optional(),
  createdAt: z.string(),
});

export type PageResponse = z.infer<typeof pageResponseSchema>;

// ─── Findings & Rule Contracts ──────────────────────────

export const updateFindingSchema = z
  .object({
    status: z.nativeEnum(FindingStatus),
    ignoreReason: z.string().max(500).trim().optional(),
  })
  .strict();

export type UpdateFindingInput = z.infer<typeof updateFindingSchema>;

export const findingsQuerySchema = z.object({
  category: z.nativeEnum(Category).optional(),
  severity: z.nativeEnum(Severity).optional(),
  status: z.nativeEnum(FindingStatus).optional(),
  ruleId: z.string().optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export interface FindingEvidence {
  observationId?: string;
  type?: ObservationType | string;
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

export interface OwaspMapping {
  wstg?: string[];
  asvs?: string[];
}

export interface RuleMetadata {
  id: string;
  name: string;
  category: Category;
  defaultSeverity: Severity;
  rationale: string;
  remediation: string;
  docsUrl?: string;
  codeExample?: string;
  owasp?: OwaspMapping;
}

export interface ObservationRecord {
  id: string;
  pageId?: string | null;
  scanId?: string | null;
  type: ObservationType | string;
  payload: Record<string, unknown>;
  schemaVersion: number;
}

export interface PageContext {
  id: string;
  url: string;
  finalUrl?: string | null;
  statusCode?: number | null;
  status: PageStatus | string;
  errorCode?: string | null;
  depth: number;
  discoveredFrom?: string | null;
  loadMs?: number | null;
  observations: ObservationRecord[];
}

export interface RuleContext {
  scanId: string;
  projectId: string;
  targetUrl: string;
  pages: PageContext[];
  siteObservations: ObservationRecord[];
}

export interface RuleFindingInput {
  ruleId: string;
  category: Category;
  severity: Severity;
  confidence: number;
  confidenceClass: ConfidenceClass;
  title: string;
  description: string;
  evidence: FindingEvidence;
  fix: FindingFix;
  pageId?: string | null;
  pageUrl?: string | null;
  fingerprint: string;
}

export interface Rule {
  metadata: RuleMetadata;
  evaluate(ctx: RuleContext): Promise<RuleFindingInput[]> | RuleFindingInput[];
}

export interface Finding {
  id?: string;
  scanId: string;
  projectId: string;
  ruleId: string;
  category: Category;
  severity: Severity;
  confidence: number;
  confidenceClass: ConfidenceClass;
  title: string;
  description: string;
  evidence: FindingEvidence;
  fix: FindingFix;
  affectedPages: AffectedPageRef[];
  affectedCount: number;
  analyzerVersion: string;
  status: FindingStatus;
  ignoreReason?: string | null;
  fingerprint: string;
  createdAt?: string;
  updatedAt?: string;
}

// ─── Observation ─────────────────────────────────────────

export const observationSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  type: z.nativeEnum(ObservationType),
  payload: z.record(z.unknown()),
  schemaVersion: z.number().default(1),
  createdAt: z.string(),
});

export type ObservationResponse = z.infer<typeof observationSchema>;

// ─── Before/After Comparison (Blueprint Phase 7) ─────────

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid id');

export const createComparisonSchema = z
  .object({
    baselineScanId: objectIdSchema,
    targetScanId: objectIdSchema,
  })
  .strict()
  .refine((v) => v.baselineScanId !== v.targetScanId, {
    message: 'Baseline and target scans must be different',
  });

export type CreateComparisonInput = z.infer<typeof createComparisonSchema>;

export interface ComparisonWarning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** Minimal finding shape the comparison engine needs (observed state). */
export interface ComparisonFindingInput {
  fingerprint: string;
  ruleId: string;
  category: Category | string;
  severity: Severity | string;
  title: string;
  status?: string;
  affectedCount?: number;
  affectedPages?: AffectedPageRef[];
  evidence?: FindingEvidence;
}

/** Minimal scan shape the comparison engine needs for scope checks. */
export interface ComparisonScanMeta {
  id: string;
  projectId: string;
  targetUrl: string;
  status: string;
  analysisStatus?: string | null;
  scannerVersion?: string | null;
  analyzerVersion?: string | null;
  scores?: ScanScores | null;
  config?: { [K in keyof ScanConfig]?: unknown } | null;
  stats?: {
    pagesCrawled?: number;
    pagesFailed?: number;
    pagesSkipped?: number;
    terminatedBy?: string | null;
  } | null;
  createdAt?: string;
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
  /** Severity-weighted movement behind the verdict (see comparison engine). */
  improvementWeight: number;
  regressionWeight: number;
  coverageReduced: boolean;
  /** False when warnings mean deltas must not be read as proof of a fix. */
  reliable: boolean;
}

export interface ComparisonScoreDeltas {
  overall: number | null;
  byCategory: Record<string, number | null>;
  baseline: ScanScores | null;
  target: ScanScores | null;
}

export interface ComparisonResult {
  verdict: ComparisonVerdict;
  summary: ComparisonSummary;
  scoreDeltas: ComparisonScoreDeltas;
  warnings: ComparisonWarning[];
  groups: {
    resolved: ComparisonFindingSnapshot[];
    new: ComparisonFindingSnapshot[];
    persisting: PersistingComparisonFinding[];
    escalated: PersistingComparisonFinding[];
    deEscalated: PersistingComparisonFinding[];
  };
}

// ─── GitHub Developer Agent (Blueprint Phase 6) ──────────

export const connectRepositorySchema = z
  .object({
    /** "owner/name" or a github.com URL. */
    repository: z.string().trim().min(3).max(300),
    branch: z.string().trim().min(1).max(255).optional(),
    /**
     * Optional GitHub token (private repos / higher rate limits). Stored
     * AES-GCM encrypted server-side, never returned by the API.
     */
    token: z.string().trim().min(10).max(500).optional(),
  })
  .strict();

export type ConnectRepositoryInput = z.infer<typeof connectRepositorySchema>;

export const analyzeRepositorySchema = z
  .object({
    branch: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

export type AnalyzeRepositoryInput = z.infer<typeof analyzeRepositorySchema>;

export type RepoCheckStatus = 'pass' | 'warn' | 'fail' | 'unknown';

export interface RepoCheck {
  id: string;
  title: string;
  status: RepoCheckStatus;
  severity: Severity | string;
  confidence: number;
  confidenceClass: ConfidenceClass | string;
  description: string;
  evidence: { paths: string[]; data?: Record<string, unknown> };
  remediation: string;
}

export interface RepoFindingCandidate {
  path: string;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

export interface RepoFindingMapping {
  findingId: string | null;
  ruleId: string;
  title: string;
  severity: string;
  candidates: RepoFindingCandidate[];
  note: string;
}

export interface RepoPatchProposal {
  id: string;
  title: string;
  description: string;
  /** Finding/check this proposal addresses, when applicable. */
  addresses: string[];
  files: string[];
  /** Unified diff text, downloadable as a .patch. Never auto-applied. */
  diff: string;
  warnings: string[];
}

export interface RepoAnalysisScope {
  branch: string;
  commitSha: string | null;
  treeEntries: number;
  treeTruncated: boolean;
  filesRead: string[];
  checksRun: string[];
  checksNotRun: { check: string; reason: string }[];
  rateLimit: { limit: number | null; remaining: number | null; resetAt: string | null } | null;
}

// ─── Error Envelope ──────────────────────────────────────

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
});

export type ErrorResponse = z.infer<typeof errorResponseSchema>;

// ─── Health ──────────────────────────────────────────────

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded', 'error']),
  db: z.enum(['connected', 'disconnected']),
  queue: z.string(),
  scannerVersion: z.string(),
  uptime: z.number(),
  timestamp: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
