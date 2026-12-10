import mongoose, { Schema, type Document } from 'mongoose';

// ─── User ────────────────────────────────────────────────

export interface IUser extends Document {
  email: string;
  /** scrypt hash (Phase 8). Null for the pre-Phase-8 seeded dev user until claimed. */
  passwordHash: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    passwordHash: {
      type: String,
      default: null,
      select: false,
    },
  },
  { timestamps: true }
);

export const User = mongoose.model<IUser>('User', userSchema);

// ─── Project ─────────────────────────────────────────────

export interface IProject extends Document {
  userId: mongoose.Types.ObjectId;
  name: string;
  rootUrl: string;
  lastScanId: mongoose.Types.ObjectId | null;
  lastScanStatus: string | null;
  lastScanAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const projectSchema = new Schema<IProject>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    rootUrl: {
      type: String,
      required: true,
      trim: true,
    },
    lastScanId: {
      type: Schema.Types.ObjectId,
      ref: 'Scan',
      default: null,
    },
    lastScanStatus: {
      type: String,
      enum: ['queued', 'running', 'completed', 'failed', 'canceled', null],
      default: null,
    },
    lastScanAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// Compound index for user-scoped project queries
projectSchema.index({ userId: 1, createdAt: -1 });

export const Project = mongoose.model<IProject>('Project', projectSchema);

// ─── Scan ────────────────────────────────────────────────

export interface IScanConfig {
  maxPages: number;
  navigationTimeoutMs: number;
  totalTimeoutMs: number;
  concurrency: number;
  queryStringPolicy: string;
  maxQueryVariantsPerPath: number;
  respectRobotsTxt: boolean;
  externalMetrics: boolean;
  assessmentMode: string;
}

export interface IScanEvent {
  type: string;
  message: string;
  timestamp: Date;
  data?: Record<string, unknown>;
}

export interface IScanStats {
  pagesCrawled: number;
  pagesQueued: number;
  pagesFailed: number;
  pagesSkipped: number;
  terminatedBy: string | null;
  events: IScanEvent[];
}

export interface IScanScores {
  overall: number;
  byCategory: Record<string, number>;
  countsBySeverity: Record<string, number>;
  totalFindings: number;
}

export interface IScan extends Document {
  projectId: mongoose.Types.ObjectId;
  targetUrl: string;
  status: string;
  analysisStatus: string | null;
  analyzerVersion: string | null;
  analyzedAt: Date | null;
  scores: IScanScores | null;
  config: IScanConfig;
  scannerVersion: string;
  idempotencyKey: string | null;
  idempotencyRequestHash: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  cancelRequestedAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  stats: IScanStats;
  createdAt: Date;
  updatedAt: Date;
}

const scanSchema = new Schema<IScan>(
  {
    projectId: {
      type: Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true,
    },
    targetUrl: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['queued', 'running', 'completed', 'failed', 'canceled'],
      default: 'queued',
      index: true,
    },
    analysisStatus: {
      type: String,
      enum: ['pending', 'running', 'completed', 'failed', null],
      default: null,
    },
    analyzerVersion: { type: String, default: null },
    analyzedAt: { type: Date, default: null },
    scores: {
      type: Schema.Types.Mixed,
      default: null,
    },
    config: {
      type: {
        maxPages: { type: Number, default: 25 },
        navigationTimeoutMs: { type: Number, default: 20000 },
        totalTimeoutMs: { type: Number, default: 300000 },
        concurrency: { type: Number, default: 2 },
        queryStringPolicy: { type: String, default: 'sorted_capped' },
        maxQueryVariantsPerPath: { type: Number, default: 3 },
        respectRobotsTxt: { type: Boolean, default: true },
        externalMetrics: { type: Boolean, default: false },
        assessmentMode: { type: String, default: 'external' },
      },
      required: true,
    },
    scannerVersion: {
      type: String,
      required: true,
    },
    // Phase 8: Idempotency-Key replay protection for scan creation.
    idempotencyKey: { type: String, default: null },
    idempotencyRequestHash: { type: String, default: null },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    cancelRequestedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    stats: {
      type: {
        pagesCrawled: { type: Number, default: 0 },
        pagesQueued: { type: Number, default: 0 },
        pagesFailed: { type: Number, default: 0 },
        pagesSkipped: { type: Number, default: 0 },
        terminatedBy: { type: String, default: null },
        events: { type: [Schema.Types.Mixed] as unknown as IScanEvent[], default: [] },
      },
      default: () => ({
        pagesCrawled: 0,
        pagesQueued: 0,
        pagesFailed: 0,
        pagesSkipped: 0,
        terminatedBy: null,
        events: [],
      }),
    },
  },
  { timestamps: true }
);

// For dashboard: list scans per project, newest first
scanSchema.index({ projectId: 1, createdAt: -1 });
// For sweeper / stalled-job recovery
scanSchema.index({ status: 1, createdAt: -1 });
// One scan per (project, Idempotency-Key); sparse so keyless scans don't collide.
scanSchema.index(
  { projectId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const Scan = mongoose.model<IScan>('Scan', scanSchema);

// ─── Page ────────────────────────────────────────────────

export interface IExtractorError {
  extractor: string;
  message: string;
}

export interface IPage extends Document {
  scanId: mongoose.Types.ObjectId;
  url: string;
  finalUrl: string | null;
  statusCode: number | null;
  status: string;
  errorCode: string | null;
  depth: number;
  discoveredFrom: string | null;
  loadMs: number | null;
  extractorErrors: IExtractorError[];
  createdAt: Date;
}

const pageSchema = new Schema<IPage>(
  {
    scanId: {
      type: Schema.Types.ObjectId,
      ref: 'Scan',
      required: true,
      index: true,
    },
    url: {
      type: String,
      required: true,
      trim: true,
    },
    finalUrl: { type: String, default: null },
    statusCode: { type: Number, default: null },
    status: {
      type: String,
      enum: ['ok', 'error', 'skipped'],
      default: 'ok',
    },
    errorCode: { type: String, default: null },
    depth: {
      type: Number,
      required: true,
      default: 0,
    },
    discoveredFrom: { type: String, default: null },
    loadMs: { type: Number, default: null },
    extractorErrors: {
      type: [{ extractor: String, message: String }],
      default: [],
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Dedupe guarantee: no duplicate URLs per scan
pageSchema.index({ scanId: 1, url: 1 }, { unique: true });
pageSchema.index({ scanId: 1, status: 1 });
pageSchema.index({ scanId: 1, depth: 1 });

export const Page = mongoose.model<IPage>('Page', pageSchema);

// ─── Page Observation ────────────────────────────────────

export interface IPageObservation extends Document {
  pageId: mongoose.Types.ObjectId | null;
  scanId: mongoose.Types.ObjectId | null;
  type: string;
  payload: Record<string, unknown>;
  schemaVersion: number;
  createdAt: Date;
}

const pageObservationSchema = new Schema<IPageObservation>(
  {
    pageId: {
      type: Schema.Types.ObjectId,
      ref: 'Page',
      default: null,
      index: true,
    },
    scanId: {
      type: Schema.Types.ObjectId,
      ref: 'Scan',
      default: null,
      index: true,
    },
    type: {
      type: String,
      enum: [
        'meta',
        'headings',
        'links',
        'images',
        'forms',
        'scripts',
        'stylesheets',
        'response_headers',
        'network_requests',
        'cookies',
        'accessibility',
        'console',
        'robots_txt',
        'sitemap',
        'content',
        'ux',
        'tls',
        'transport',
        'external_metrics',
      ],
      required: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },
    schemaVersion: {
      type: Number,
      default: 1,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Efficient lookup: all observations for a page or scan, by type
pageObservationSchema.index({ pageId: 1, type: 1 });
pageObservationSchema.index({ scanId: 1, type: 1 });
pageObservationSchema.index({ type: 1 });

export const PageObservation = mongoose.model<IPageObservation>(
  'PageObservation',
  pageObservationSchema
);

// ─── Finding ─────────────────────────────────────────────

export interface IFindingEvidence {
  observationId?: string;
  type?: string;
  excerpt?: string;
  selector?: string;
  data?: Record<string, unknown>;
}

export interface IFindingFix {
  summary: string;
  docsUrl?: string;
  codeExample?: string;
}

export interface IAffectedPageRef {
  pageId: string;
  url: string;
  evidence?: IFindingEvidence;
}

export interface IFinding extends Document {
  scanId: mongoose.Types.ObjectId;
  projectId: mongoose.Types.ObjectId;
  ruleId: string;
  category: string;
  severity: string;
  confidence: number;
  confidenceClass: string;
  title: string;
  description: string;
  evidence: IFindingEvidence;
  fix: IFindingFix;
  affectedPages: IAffectedPageRef[];
  affectedCount: number;
  analyzerVersion: string;
  status: string;
  ignoreReason: string | null;
  fingerprint: string;
  createdAt: Date;
  updatedAt: Date;
}

const findingSchema = new Schema<IFinding>(
  {
    scanId: {
      type: Schema.Types.ObjectId,
      ref: 'Scan',
      required: true,
      index: true,
    },
    projectId: {
      type: Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true,
    },
    ruleId: { type: String, required: true, index: true },
    category: {
      type: String,
      enum: ['seo', 'accessibility', 'performance', 'security', 'ux', 'content', 'ecommerce'],
      required: true,
      index: true,
    },
    severity: {
      type: String,
      enum: ['critical', 'high', 'medium', 'low', 'info'],
      required: true,
      index: true,
    },
    confidence: { type: Number, min: 0, max: 1, default: 1 },
    confidenceClass: {
      type: String,
      enum: ['confirmed_observation', 'strong_evidence', 'potential', 'informational'],
      default: 'confirmed_observation',
    },
    title: { type: String, required: true },
    description: { type: String, required: true },
    evidence: { type: Schema.Types.Mixed, default: {} },
    fix: { type: Schema.Types.Mixed, default: {} },
    // Stored as free-form Mixed docs; cast because Mongoose's schema typing
    // does not accept [Mixed] for a typed array field.
    affectedPages: { type: [Schema.Types.Mixed] as unknown as IAffectedPageRef[], default: [] },
    affectedCount: { type: Number, default: 1 },
    analyzerVersion: { type: String, required: true },
    status: {
      type: String,
      enum: ['open', 'fixed', 'ignored'],
      default: 'open',
      index: true,
    },
    ignoreReason: { type: String, default: null },
    fingerprint: { type: String, required: true },
  },
  { timestamps: true }
);

findingSchema.index({ scanId: 1, fingerprint: 1 }, { unique: true });
findingSchema.index({ scanId: 1, category: 1, severity: 1 });
findingSchema.index({ projectId: 1, fingerprint: 1 });

export const Finding = mongoose.model<IFinding>('Finding', findingSchema);

// ─── Comparison (Blueprint Phase 7) ──────────────────────
// Blueprint entity: Comparison { beforeScanId, afterScanId, result }.
// Repo naming follows the task/API vocabulary (baseline/target). The full
// grouped result (compact finding snapshots) is stored, not recomputed on
// read: re-analyzing a scan replaces its findings, and a validation record
// must keep showing what was actually compared at the time.

export interface IComparison extends Document {
  projectId: mongoose.Types.ObjectId;
  baselineScanId: mongoose.Types.ObjectId;
  targetScanId: mongoose.Types.ObjectId;
  verdict: string;
  summary: Record<string, unknown>;
  scoreDeltas: Record<string, unknown>;
  warnings: { code: string; message: string; details?: unknown }[];
  groups: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const comparisonSchema = new Schema<IComparison>(
  {
    projectId: {
      type: Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true,
    },
    baselineScanId: {
      type: Schema.Types.ObjectId,
      ref: 'Scan',
      required: true,
      index: true,
    },
    targetScanId: {
      type: Schema.Types.ObjectId,
      ref: 'Scan',
      required: true,
      index: true,
    },
    verdict: {
      type: String,
      enum: ['improved', 'regressed', 'mixed', 'no_change'],
      required: true,
      index: true,
    },
    summary: { type: Schema.Types.Mixed, required: true },
    scoreDeltas: { type: Schema.Types.Mixed, required: true },
    warnings: {
      type: [
        {
          code: { type: String, required: true },
          message: { type: String, required: true },
          details: { type: Schema.Types.Mixed },
        },
      ],
      default: [],
    },
    groups: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true }
);

// Remediation history per project, newest first
comparisonSchema.index({ projectId: 1, createdAt: -1 });

export const Comparison = mongoose.model<IComparison>('Comparison', comparisonSchema);

// ─── AIRun (Blueprint Phase 4) ───────────────────────────
// Blueprint entity: AIRun { findingId, model, promptVersion, inputHash,
// output }. Every explanation attempt is traced, including failures and
// not-configured requests. Only schema-validated output is stored in
// `output`; the API key is never stored or logged.
// Omit Document's `model()` method: this document has a `model` string field
// (the LLM model name), which would otherwise clash with it.
export interface IAIRun extends Omit<Document, 'model'> {
  findingId: mongoose.Types.ObjectId;
  scanId: mongoose.Types.ObjectId;
  projectId: mongoose.Types.ObjectId;
  provider: string;
  model: string;
  promptVersion: string;
  inputHash: string;
  evidenceRefs: string[];
  status: string; // success | failed | not_configured
  output: Record<string, unknown> | null;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  } | null;
  latencyMs: number | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const aiRunSchema = new Schema<IAIRun>(
  {
    findingId: { type: Schema.Types.ObjectId, ref: 'Finding', required: true, index: true },
    scanId: { type: Schema.Types.ObjectId, ref: 'Scan', required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    provider: { type: String, required: true },
    model: { type: String, required: true },
    promptVersion: { type: String, required: true },
    inputHash: { type: String, required: true, index: true },
    evidenceRefs: { type: [String], default: [] },
    status: {
      type: String,
      enum: ['success', 'failed', 'not_configured'],
      required: true,
      index: true,
    },
    output: { type: Schema.Types.Mixed, default: null },
    usage: { type: Schema.Types.Mixed, default: null },
    latencyMs: { type: Number, default: null },
    errorMessage: { type: String, default: null },
  },
  { timestamps: true }
);

// Cache lookup: same finding + evidence + model + prompt version
aiRunSchema.index({ findingId: 1, inputHash: 1, model: 1, promptVersion: 1, status: 1 });
aiRunSchema.index({ scanId: 1, createdAt: -1 });

export const AIRun = mongoose.model<IAIRun>('AIRun', aiRunSchema);

// ─── APIKey (Blueprint Phase 8) ──────────────────────────
// Blueprint entity: APIKey { projectId, prefix, hash, scopes, revokedAt }.
// Raw keys are shown once at creation and never stored — only the SHA-256
// hash and a display prefix. projectId null = all of the owner's projects.
export interface IApiKey extends Document {
  userId: mongoose.Types.ObjectId;
  projectId: mongoose.Types.ObjectId | null;
  name: string;
  prefix: string;
  keyHash: string;
  scopes: string[]; // 'read' | 'write'
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const apiKeySchema = new Schema<IApiKey>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    prefix: { type: String, required: true },
    keyHash: { type: String, required: true, unique: true, index: true, select: false },
    scopes: {
      type: [String],
      enum: ['read', 'write'],
      default: ['read'],
      validate: {
        validator: (v: string[]) => v.length > 0,
        message: 'At least one scope is required',
      },
    },
    lastUsedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

apiKeySchema.index({ userId: 1, createdAt: -1 });

export const ApiKey = mongoose.model<IApiKey>('ApiKey', apiKeySchema);

// ─── Repository + RepoAnalysis (Blueprint Phase 6) ───────
// Blueprint entity: Repository { projectId, installationId, owner, repo }.
// Repo reality: no GitHub App installation — a repo is connected by
// owner/name (public) or with a user-supplied token (private). The token
// is stored AES-GCM encrypted (select:false) and never returned by the
// API. Analyses store the full check/mapping/proposal result, like
// Comparison: a record of what was actually observed at that commit.

export interface IRepository extends Document {
  projectId: mongoose.Types.ObjectId;
  owner: string;
  repo: string;
  htmlUrl: string;
  defaultBranch: string;
  branch: string;
  visibility: string; // public | private
  /** AES-GCM ciphertext (v1.iv.tag.data), never selected by default. */
  tokenCiphertext: string | null;
  lastAnalyzedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const repositorySchema = new Schema<IRepository>(
  {
    projectId: {
      type: Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      unique: true,
      index: true,
    },
    owner: { type: String, required: true, trim: true },
    repo: { type: String, required: true, trim: true },
    htmlUrl: { type: String, required: true },
    defaultBranch: { type: String, required: true },
    branch: { type: String, required: true },
    visibility: { type: String, enum: ['public', 'private'], default: 'public' },
    tokenCiphertext: { type: String, default: null, select: false },
    lastAnalyzedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export const Repository = mongoose.model<IRepository>('Repository', repositorySchema);

export interface IRepoAnalysis extends Document {
  repositoryId: mongoose.Types.ObjectId;
  projectId: mongoose.Types.ObjectId;
  owner: string;
  repo: string;
  branch: string;
  commitSha: string | null;
  status: string; // completed | failed
  summary: Record<string, unknown>;
  checks: Record<string, unknown>[];
  findingMappings: Record<string, unknown>[];
  proposals: Record<string, unknown>[];
  scope: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const repoAnalysisSchema = new Schema<IRepoAnalysis>(
  {
    repositoryId: { type: Schema.Types.ObjectId, ref: 'Repository', required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    owner: { type: String, required: true },
    repo: { type: String, required: true },
    branch: { type: String, required: true },
    commitSha: { type: String, default: null },
    status: { type: String, enum: ['completed', 'failed'], required: true },
    summary: { type: Schema.Types.Mixed, default: {} },
    checks: { type: [Schema.Types.Mixed] as unknown as Record<string, unknown>[], default: [] },
    findingMappings: {
      type: [Schema.Types.Mixed] as unknown as Record<string, unknown>[],
      default: [],
    },
    proposals: { type: [Schema.Types.Mixed] as unknown as Record<string, unknown>[], default: [] },
    scope: { type: Schema.Types.Mixed, default: {} },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
  },
  { timestamps: true }
);

repoAnalysisSchema.index({ projectId: 1, createdAt: -1 });

export const RepoAnalysis = mongoose.model<IRepoAnalysis>('RepoAnalysis', repoAnalysisSchema);
