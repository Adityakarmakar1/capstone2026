import { describe, it, expect } from 'vitest';
import {
  certificateDaysRemaining,
  externalMetricsEnabled,
  inspectTls,
  inspectTransport,
  isWeakTlsProtocol,
} from '../site-security.js';

describe('Site security collectors (Phase 2/3)', () => {
  it('classifies weak TLS protocols', () => {
    expect(isWeakTlsProtocol('TLSv1')).toBe(true);
    expect(isWeakTlsProtocol('TLSv1.0')).toBe(true);
    expect(isWeakTlsProtocol('TLSv1.1')).toBe(true);
    expect(isWeakTlsProtocol('SSLv3')).toBe(true);
    expect(isWeakTlsProtocol('TLSv1.2')).toBe(false);
    expect(isWeakTlsProtocol('TLSv1.3')).toBe(false);
    expect(isWeakTlsProtocol(null)).toBe(false);
  });

  it('computes certificate days remaining', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    expect(certificateDaysRemaining('2026-12-20T00:00:00Z', now)).toBe(10);
    expect(certificateDaysRemaining('2026-12-01T00:00:00Z', now)).toBe(-9);
    expect(certificateDaysRemaining(null, now)).toBeNull();
    expect(certificateDaysRemaining('not-a-date', now)).toBeNull();
  });

  it('refuses TLS inspection of SSRF-blocked hosts without connecting', async () => {
    const result = await inspectTls('https://127.0.0.1/');
    expect(result.connected).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('refuses transport check of SSRF-blocked hosts without fetching', async () => {
    const result = await inspectTransport('http://169.254.169.254/latest/meta-data/');
    expect(result.servesOverHttp).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('external metrics are opt-in via scan config or env', () => {
    const original = process.env.SITEIQ_EXTERNAL_METRICS;
    delete process.env.SITEIQ_EXTERNAL_METRICS;
    expect(externalMetricsEnabled(false)).toBe(false);
    expect(externalMetricsEnabled(true)).toBe(true);
    process.env.SITEIQ_EXTERNAL_METRICS = '1';
    expect(externalMetricsEnabled(false)).toBe(true);
    if (original === undefined) delete process.env.SITEIQ_EXTERNAL_METRICS;
    else process.env.SITEIQ_EXTERNAL_METRICS = original;
  });
});
