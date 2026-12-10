// ─── Status Enums ────────────────────────────────────────

export const ScanStatus = {
  QUEUED: 'queued',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELED: 'canceled',
} as const;

export type ScanStatus = (typeof ScanStatus)[keyof typeof ScanStatus];

export const PageStatus = {
  OK: 'ok',
  ERROR: 'error',
  SKIPPED: 'skipped',
} as const;

export type PageStatus = (typeof PageStatus)[keyof typeof PageStatus];

export const JobStatus = {
  PENDING: 'pending',
  ACTIVE: 'active',
  COMPLETED: 'completed',
  FAILED: 'failed',
} as const;

export type JobStatus = (typeof JobStatus)[keyof typeof JobStatus];

// ─── Assessment Mode ─────────────────────────────────────

export const AssessmentMode = {
  EXTERNAL: 'external',
  AUTHENTICATED: 'authenticated',
  REPOSITORY: 'repository',
  COMBINED: 'combined',
} as const;

export type AssessmentMode = (typeof AssessmentMode)[keyof typeof AssessmentMode];

// ─── Observation Types ───────────────────────────────────

export const ObservationType = {
  META: 'meta',
  HEADINGS: 'headings',
  LINKS: 'links',
  IMAGES: 'images',
  FORMS: 'forms',
  SCRIPTS: 'scripts',
  STYLESHEETS: 'stylesheets',
  RESPONSE_HEADERS: 'response_headers',
  NETWORK_REQUESTS: 'network_requests',
  COOKIES: 'cookies',
  ACCESSIBILITY: 'accessibility',
  CONSOLE: 'console',
  ROBOTS_TXT: 'robots_txt',
  SITEMAP: 'sitemap',
  CONTENT: 'content',
  UX: 'ux',
  TLS: 'tls',
  TRANSPORT: 'transport',
  EXTERNAL_METRICS: 'external_metrics',
  ECOMMERCE: 'ecommerce',
} as const;

export type ObservationType = (typeof ObservationType)[keyof typeof ObservationType];

export const FindingStatus = {
  OPEN: 'open',
  FIXED: 'fixed',
  IGNORED: 'ignored',
} as const;

export type FindingStatus = (typeof FindingStatus)[keyof typeof FindingStatus];

export const AnalysisStatus = {
  PENDING: 'pending',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
} as const;

export type AnalysisStatus = (typeof AnalysisStatus)[keyof typeof AnalysisStatus];

// ─── Error Codes ─────────────────────────────────────────

export const ScanErrorCode = {
  BROWSER_CRASH: 'browser_crash',
  TOTAL_TIMEOUT: 'total_timeout',
  INTERNAL_ERROR: 'internal_error',
  SSRF_BLOCKED: 'ssrf_blocked',
  INVALID_URL: 'invalid_url',
} as const;

export type ScanErrorCode = (typeof ScanErrorCode)[keyof typeof ScanErrorCode];

export const PageErrorCode = {
  TIMEOUT: 'timeout',
  DNS: 'dns',
  BLOCKED_SSRF: 'blocked_ssrf',
  HTTP_4XX: 'http_4xx',
  HTTP_5XX: 'http_5xx',
  NET_ERROR: 'net_error',
  CRASH: 'crash',
} as const;

export type PageErrorCode = (typeof PageErrorCode)[keyof typeof PageErrorCode];

// ─── Query String Policy ─────────────────────────────────

export const QueryStringPolicy = {
  SORTED_CAPPED: 'sorted_capped',
  STRIP: 'strip',
  KEEP: 'keep',
} as const;

export type QueryStringPolicy = (typeof QueryStringPolicy)[keyof typeof QueryStringPolicy];

// ─── Finding Severity & Category (Phase 2+ forward hooks) ──

export const Severity = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
  INFO: 'info',
} as const;

export type Severity = (typeof Severity)[keyof typeof Severity];

export const Category = {
  SEO: 'seo',
  ACCESSIBILITY: 'accessibility',
  PERFORMANCE: 'performance',
  SECURITY: 'security',
  UX: 'ux',
  CONTENT: 'content',
  ECOMMERCE: 'ecommerce',
} as const;

export type Category = (typeof Category)[keyof typeof Category];

// ─── Finding confidence classes (Blueprint Phase 3) ──────

export const ConfidenceClass = {
  CONFIRMED_OBSERVATION: 'confirmed_observation',
  STRONG_EVIDENCE: 'strong_evidence',
  POTENTIAL: 'potential',
  INFORMATIONAL: 'informational',
} as const;

export type ConfidenceClass = (typeof ConfidenceClass)[keyof typeof ConfidenceClass];

// ─── Before/after comparison (Blueprint Phase 7) ─────────

export const ComparisonVerdict = {
  IMPROVED: 'improved',
  REGRESSED: 'regressed',
  MIXED: 'mixed',
  NO_CHANGE: 'no_change',
} as const;

export type ComparisonVerdict = (typeof ComparisonVerdict)[keyof typeof ComparisonVerdict];

/** Map a numeric confidence (0–1) onto the blueprint confidence classes. */
export function confidenceClassFor(confidence: number, severity?: string): ConfidenceClass {
  if (severity === 'info') return ConfidenceClass.INFORMATIONAL;
  if (confidence >= 0.95) return ConfidenceClass.CONFIRMED_OBSERVATION;
  if (confidence >= 0.8) return ConfidenceClass.STRONG_EVIDENCE;
  if (confidence >= 0.5) return ConfidenceClass.POTENTIAL;
  return ConfidenceClass.INFORMATIONAL;
}
