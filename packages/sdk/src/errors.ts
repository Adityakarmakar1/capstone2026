/**
 * Typed errors mapped from the SiteIQ API error envelope:
 * `{ error: { code, message, details? }, data? }`.
 */
export class SiteIQError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** Some error responses also carry a `data` payload (e.g. AI runs). */
  readonly data?: unknown;

  constructor(message: string, opts: { status: number; code: string; details?: unknown; data?: unknown }) {
    super(message);
    this.name = 'SiteIQError';
    this.status = opts.status;
    this.code = opts.code;
    this.details = opts.details;
    this.data = opts.data;
  }
}

/** 401/403 — missing, invalid, revoked, or insufficiently scoped API key. */
export class SiteIQAuthError extends SiteIQError {
  constructor(message: string, opts: { status: number; code: string; details?: unknown; data?: unknown }) {
    super(message, opts);
    this.name = 'SiteIQAuthError';
  }
}

/** 404 — resource missing or not owned by the key's user/project scope. */
export class SiteIQNotFoundError extends SiteIQError {
  constructor(message: string, opts: { status: number; code: string; details?: unknown; data?: unknown }) {
    super(message, opts);
    this.name = 'SiteIQNotFoundError';
  }
}

/** 400/422 — validation or semantic rejection (details may list reasons). */
export class SiteIQValidationError extends SiteIQError {
  constructor(message: string, opts: { status: number; code: string; details?: unknown; data?: unknown }) {
    super(message, opts);
    this.name = 'SiteIQValidationError';
  }
}

/** 429 — rate limited. `retryAfterSeconds` is set when the API sends it. */
export class SiteIQRateLimitError extends SiteIQError {
  readonly retryAfterSeconds?: number;
  constructor(
    message: string,
    opts: { status: number; code: string; details?: unknown; data?: unknown; retryAfterSeconds?: number }
  ) {
    super(message, opts);
    this.name = 'SiteIQRateLimitError';
    this.retryAfterSeconds = opts.retryAfterSeconds;
  }
}

/** The request did not finish within the configured timeout. */
export class SiteIQTimeoutError extends Error {
  readonly timeoutMs: number;
  /** For waitForScan: the last scan state observed before giving up. */
  readonly lastScan?: unknown;
  constructor(message: string, timeoutMs: number, lastScan?: unknown) {
    super(message);
    this.name = 'SiteIQTimeoutError';
    this.timeoutMs = timeoutMs;
    this.lastScan = lastScan;
  }
}

/** fetch itself failed (DNS, connection refused, TLS, …). */
export class SiteIQNetworkError extends Error {
  readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'SiteIQNetworkError';
    this.cause = cause;
  }
}

export function errorFromResponse(
  status: number,
  body: unknown,
  retryAfterSeconds?: number
): SiteIQError {
  const envelope = (body ?? {}) as {
    error?: { code?: string; message?: string; details?: unknown };
    data?: unknown;
  };
  const code = envelope.error?.code ?? 'UNKNOWN_ERROR';
  const message = envelope.error?.message ?? `SiteIQ API request failed with HTTP ${status}`;
  const opts = { status, code, details: envelope.error?.details, data: envelope.data };
  if (status === 401 || status === 403) return new SiteIQAuthError(message, opts);
  if (status === 404) return new SiteIQNotFoundError(message, opts);
  if (status === 400 || status === 422) return new SiteIQValidationError(message, opts);
  if (status === 429) return new SiteIQRateLimitError(message, { ...opts, retryAfterSeconds });
  return new SiteIQError(message, opts);
}
