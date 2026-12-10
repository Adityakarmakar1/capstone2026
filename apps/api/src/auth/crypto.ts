import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import logger from '../logger.js';

/**
 * Phase 8 auth primitives — Node crypto only, no new dependency.
 * Passwords: scrypt (memory-hard KDF). Sessions: HS256 JWT signed with
 * SITEIQ_JWT_SECRET. API keys: random secret, SHA-256 hash at rest.
 */

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
) => Promise<Buffer>;

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, KEY_LEN, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), derived.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) {
    // Spend comparable time so login timing doesn't reveal account state.
    await scryptAsync(password, randomBytes(16), KEY_LEN, SCRYPT).catch(() => undefined);
    return false;
  }
  try {
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, n, r, p, saltB64, hashB64] = parts;
    const expected = Buffer.from(hashB64, 'base64url');
    const derived = await scryptAsync(password, Buffer.from(saltB64, 'base64url'), expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

// ─── JWT (HS256) ─────────────────────────────────────────

export interface JwtPayload {
  sub: string;
  email: string;
  iat: number;
  exp: number;
}

const DEV_FALLBACK_SECRET = 'siteiq-dev-only-jwt-secret-change-me';
let warnedDevSecret = false;

export function getJwtSecret(): string {
  const secret = process.env.SITEIQ_JWT_SECRET;
  if (secret && secret.length >= 16) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SITEIQ_JWT_SECRET must be set (min 16 chars) in production. Generate one with: openssl rand -hex 32');
  }
  if (!warnedDevSecret) {
    warnedDevSecret = true;
    logger.warn('SITEIQ_JWT_SECRET not set — using a dev-only fallback secret. Set it in .env (openssl rand -hex 32).');
  }
  return DEV_FALLBACK_SECRET;
}

/** Fail fast at boot in production rather than on first login. */
export function assertAuthConfig(): void {
  getJwtSecret();
  if (process.env.NODE_ENV === 'production' && process.env.SITEIQ_DEV_AUTH === '1') {
    logger.warn('SITEIQ_DEV_AUTH=1 is ignored in production.');
  }
}

const b64url = (input: Buffer | string) =>
  Buffer.from(input).toString('base64url');

export const JWT_TTL_SECONDS = 7 * 24 * 60 * 60;

export function signJwt(user: { id: string; email: string }, ttlSeconds = JWT_TTL_SECONDS): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ sub: user.id, email: user.email, iat: now, exp: now + ttlSeconds }));
  const signature = createHmac('sha256', getJwtSecret()).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export function verifyJwt(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  let parsedHeader: any;
  let parsedPayload: any;
  try {
    parsedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    parsedPayload = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (parsedHeader?.alg !== 'HS256') return null;
  const expected = createHmac('sha256', getJwtSecret()).update(`${header}.${payload}`).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  if (typeof parsedPayload?.sub !== 'string' || typeof parsedPayload?.exp !== 'number') return null;
  if (parsedPayload.exp <= Math.floor(Date.now() / 1000)) return null;
  return parsedPayload as JwtPayload;
}

// ─── API keys ────────────────────────────────────────────

export function generateApiKey(): { rawKey: string; prefix: string; keyHash: string } {
  const secret = randomBytes(32).toString('base64url');
  const rawKey = `siq_live_${secret}`;
  return {
    rawKey,
    // Display prefix only — enough to identify the key in a list, useless alone.
    prefix: rawKey.slice(0, 'siq_live_'.length + 6),
    keyHash: hashApiKey(rawKey),
  };
}

export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey).digest('hex');
}

export function isApiKey(value: string): boolean {
  return value.startsWith('siq_live_');
}
