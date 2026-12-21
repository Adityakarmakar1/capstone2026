import { describe, it, expect } from 'vitest';
import { redisConnectionFromUrl } from '../redis.js';

describe('redisConnectionFromUrl', () => {
  it('parses plain local redis:// URLs', () => {
    const o = redisConnectionFromUrl('redis://localhost:6379');
    expect(o.host).toBe('localhost');
    expect(o.port).toBe(6379);
    expect(o.username).toBeUndefined();
    expect(o.password).toBeUndefined();
    expect(o.tls).toBeUndefined();
    expect(o.maxRetriesPerRequest).toBeNull();
  });

  it('preserves auth + TLS for managed rediss:// URLs (Upstash)', () => {
    const o = redisConnectionFromUrl('rediss://default:s3cret@eu1-example.upstash.io:6379');
    expect(o.host).toBe('eu1-example.upstash.io');
    expect(o.port).toBe(6379);
    expect(o.username).toBe('default');
    expect(o.password).toBe('s3cret');
    expect(o.tls).toEqual({});
  });

  it('URL-decodes credentials and defaults rediss port to 6380', () => {
    const o = redisConnectionFromUrl('rediss://default:p%40ss%3Aword@host.example');
    expect(o.password).toBe('p@ss:word');
    expect(o.port).toBe(6380);
  });
});
