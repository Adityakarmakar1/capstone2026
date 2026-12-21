// ─── Redis connection options from REDIS_URL ──────────────
// Managed Redis (e.g. Upstash) hands out rediss:// URLs carrying a
// username, password and TLS. Parsing only host/port (the old code)
// silently drops auth + TLS and the connection is refused. This
// helper preserves every part of the URL for BullMQ/ioredis.

export interface RedisConnectionOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls?: Record<string, never>;
  maxRetriesPerRequest: null;
  enableReadyCheck: boolean;
}

export function redisConnectionFromUrl(redisUrl: string): RedisConnectionOptions {
  const url = new URL(redisUrl);
  const options: RedisConnectionOptions = {
    host: url.hostname,
    port: parseInt(url.port || (url.protocol === 'rediss:' ? '6380' : '6379')),
    // BullMQ requires maxRetriesPerRequest: null for blocking commands.
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
  if (url.username) options.username = decodeURIComponent(url.username);
  if (url.password) options.password = decodeURIComponent(url.password);
  if (url.protocol === 'rediss:') options.tls = {};
  return options;
}
