import mongoose, { Schema, type Document } from 'mongoose';

// ─── User ────────────────────────────────────────────────

export interface IUser extends Document {
  email: string;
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

export interface IScan extends Document {
  projectId: mongoose.Types.ObjectId;
  targetUrl: string;
  status: string;
  config: IScanConfig;
  scannerVersion: string;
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
    config: {
      type: {
        maxPages: { type: Number, default: 25 },
        navigationTimeoutMs: { type: Number, default: 20000 },
        totalTimeoutMs: { type: Number, default: 300000 },
        concurrency: { type: Number, default: 2 },
        queryStringPolicy: { type: String, default: 'sorted_capped' },
        maxQueryVariantsPerPath: { type: Number, default: 3 },
        respectRobotsTxt: { type: Boolean, default: true },
        assessmentMode: { type: String, default: 'external' },
      },
      required: true,
    },
    scannerVersion: {
      type: String,
      required: true,
    },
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
        events: { type: [Schema.Types.Mixed], default: [] },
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

export const Scan = mongoose.model<IScan>('Scan', scanSchema);

// ─── Page ────────────────────────────────────────────────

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
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Dedupe guarantee: no duplicate URLs per scan
pageSchema.index({ scanId: 1, url: 1 }, { unique: true });

export const Page = mongoose.model<IPage>('Page', pageSchema);

// ─── Page Observation ────────────────────────────────────

export interface IPageObservation extends Document {
  pageId: mongoose.Types.ObjectId;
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
      required: true,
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

// Efficient lookup: all observations for a page, by type
pageObservationSchema.index({ pageId: 1, type: 1 });

export const PageObservation = mongoose.model<IPageObservation>(
  'PageObservation',
  pageObservationSchema
);
