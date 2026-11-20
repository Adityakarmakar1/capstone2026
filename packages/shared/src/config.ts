import { z } from 'zod';

// ─── Server Config Schema ────────────────────────────────
// Loaded once per process. Invalid config crashes early with readable errors.

const serverConfigSchema = z.object({
  nodeEnv: z.enum(['development', 'production', 'test']).default('development'),
  port: z.coerce.number().int().min(1).max(65535).default(4000),
  workerHealthPort: z.coerce.number().int().min(1).max(65535).default(4001),

  // MongoDB
  mongodbUri: z.string().min(1, 'MONGODB_URI is required'),

  // Redis
  redisUrl: z.string().default('redis://localhost:6379'),

  // Auth
  devUserEmail: z.string().email().default('dev@siteiq.local'),

  // CORS
  corsOrigin: z.string().default('http://localhost:5173'),

  // Scan defaults
  scanMaxPagesDefault: z.coerce.number().int().min(1).default(25),
  scanMaxPagesHard: z.coerce.number().int().min(1).default(100),
  scanNavTimeoutMsDefault: z.coerce.number().int().min(1000).default(20000),
  scanTotalTimeoutMsDefault: z.coerce.number().int().min(10000).default(300000),
  scanConcurrencyDefault: z.coerce.number().int().min(1).default(2),
  scanConcurrencyHard: z.coerce.number().int().min(1).default(4),

  // Logging
  logLevel: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),

  // Scanner
  scannerVersion: z.string().default('0.1.0'),

  // SSRF test override
  ssrfAllowlistHosts: z.string().optional(),
});

export type ServerConfig = z.infer<typeof serverConfigSchema>;

let _config: ServerConfig | null = null;

/**
 * Load and validate server config from environment variables.
 * Crashes the process with a readable error if validation fails.
 * Cached after first load.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  if (_config) return _config;

  const raw = {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    workerHealthPort: env.WORKER_HEALTH_PORT,
    mongodbUri: env.MONGODB_URI,
    redisUrl: env.REDIS_URL,
    devUserEmail: env.DEV_USER_EMAIL,
    corsOrigin: env.CORS_ORIGIN,
    scanMaxPagesDefault: env.SCAN_MAX_PAGES_DEFAULT,
    scanMaxPagesHard: env.SCAN_MAX_PAGES_HARD,
    scanNavTimeoutMsDefault: env.SCAN_NAV_TIMEOUT_MS_DEFAULT,
    scanTotalTimeoutMsDefault: env.SCAN_TOTAL_TIMEOUT_MS_DEFAULT,
    scanConcurrencyDefault: env.SCAN_CONCURRENCY_DEFAULT,
    scanConcurrencyHard: env.SCAN_CONCURRENCY_HARD,
    logLevel: env.LOG_LEVEL,
    scannerVersion: env.SCANNER_VERSION,
    ssrfAllowlistHosts: env.SSRF_ALLOWLIST_HOSTS,
  };

  const result = serverConfigSchema.safeParse(raw);

  if (!result.success) {
    const errors = result.error.issues
      .map((i) => `  • ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    console.error(`\n❌ Configuration Error:\n${errors}\n`);
    console.error('Check your .env file against .env.example\n');
    process.exit(1);
  }

  // Safety: refuse SSRF allowlist in production
  if (result.data.nodeEnv === 'production' && result.data.ssrfAllowlistHosts) {
    console.error('\n❌ SSRF_ALLOWLIST_HOSTS is not allowed in production\n');
    process.exit(1);
  }

  _config = result.data;
  return _config;
}

/**
 * Get the cached config. Throws if not loaded yet.
 */
export function getConfig(): ServerConfig {
  if (!_config) {
    throw new Error('Config not loaded. Call loadConfig() first.');
  }
  return _config;
}

/**
 * Reset config cache (for testing).
 */
export function resetConfig(): void {
  _config = null;
}
