import { describe, it, expect } from 'vitest';
import { normalizeUrl, UrlDeduplicator } from '../normalizer.ts';

describe('URL Normalizer', () => {

  it('normalizes scheme to lowercase', () => {
    expect(normalizeUrl('HTTP://EXAMPLE.COM')).toContain('http://example.com');
  });

  it('strips fragment', () => {
    expect(normalizeUrl('https://example.com/page#section')).toBe('https://example.com/page');
  });

  it('strips default http port', () => {
    expect(normalizeUrl('http://example.com:80/path')).toBe('http://example.com/path');
  });

  it('strips default https port', () => {
    expect(normalizeUrl('https://example.com:443/path')).toBe('https://example.com/path');
  });

  it('preserves non-default port', () => {
    const result = normalizeUrl('http://example.com:8080/path');
    expect(result).toContain(':8080');
  });

  it('strips trailing dot from hostname', () => {
    const result = normalizeUrl('http://example.com./path');
    expect(result).not.toContain('com.');
  });

  it('strips tracking params in sorted_capped mode', () => {
    const result = normalizeUrl('https://example.com/?utm_source=google&q=test', undefined, 'sorted_capped');
    expect(result).not.toContain('utm_source');
    expect(result).toContain('q=test');
  });

  it('strips ALL params in strip mode', () => {
    const result = normalizeUrl('https://example.com/?q=test&utm_source=google', undefined, 'strip');
    expect(result).toBe('https://example.com/');
  });

  it('keeps params in keep mode', () => {
    const result = normalizeUrl('https://example.com/?q=test', undefined, 'keep');
    expect(result).toContain('q=test');
  });

  it('sorts query params in sorted_capped mode', () => {
    const r1 = normalizeUrl('https://example.com/?b=2&a=1', undefined, 'sorted_capped');
    const r2 = normalizeUrl('https://example.com/?a=1&b=2', undefined, 'sorted_capped');
    expect(r1).toBe(r2);
  });

  it('resolves relative URL against base', () => {
    const result = normalizeUrl('/about', 'https://example.com');
    expect(result).toBe('https://example.com/about');
  });

  it('returns null for non-http/https scheme', () => {
    expect(normalizeUrl('ftp://example.com')).toBeNull();
    expect(normalizeUrl('javascript:void(0)')).toBeNull();
    expect(normalizeUrl('mailto:user@example.com')).toBeNull();
  });
});

describe('UrlDeduplicator', () => {
  it('marks URL as seen and skips on second visit', () => {
    const dedup = new UrlDeduplicator(3);
    dedup.markSeen('https://example.com/page');
    expect(dedup.shouldSkip('https://example.com/page')).toBe('duplicate');
  });

  it('allows first visit', () => {
    const dedup = new UrlDeduplicator(3);
    expect(dedup.shouldSkip('https://example.com/page')).toBeNull();
  });

  it('enforces query variant limit', () => {
    const dedup = new UrlDeduplicator(2);
    dedup.markSeen('https://example.com/list?page=1');
    dedup.markSeen('https://example.com/list?page=2');
    expect(dedup.shouldSkip('https://example.com/list?page=3')).toBe('query_explosion');
  });

  it('does not count non-query URLs toward variant limit', () => {
    const dedup = new UrlDeduplicator(1);
    dedup.markSeen('https://example.com/list?page=1');
    // /about has no query, should not trigger query_explosion
    expect(dedup.shouldSkip('https://example.com/about')).toBeNull();
  });

  it('returns correct size', () => {
    const dedup = new UrlDeduplicator(3);
    dedup.markSeen('https://example.com/a');
    dedup.markSeen('https://example.com/b');
    expect(dedup.size).toBe(2);
  });
});
