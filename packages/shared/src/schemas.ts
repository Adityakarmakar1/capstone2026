import { z } from 'zod';
import {
  ScanStatus,
  PageStatus,
  AssessmentMode,
  ObservationType,
  QueryStringPolicy,
  Severity,
  Category,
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

export const scanResponseSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  targetUrl: z.string(),
  status: z.nativeEnum(ScanStatus),
  config: scanConfigSchema,
  scannerVersion: z.string(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  cancelRequestedAt: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  finishedAt: z.string().nullable().optional(),
  stats: scanStatsSchema,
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
  createdAt: z.string(),
});

export type PageResponse = z.infer<typeof pageResponseSchema>;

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

// ─── Analyzer stub (Phase 2+ forward hook) ───────────────

export interface Rule {
  id: string;
  category: Category;
  severity: Severity;
  name: string;
  description: string;
  run(observations: ObservationResponse[]): Promise<Finding[]>;
}

export interface Finding {
  ruleId: string;
  category: Category;
  severity: Severity;
  confidence: number;
  message: string;
  evidence: Record<string, unknown>;
  pageId: string;
  fingerprint: string;
}
