import tls from 'tls';
import { PageObservation } from '@siteiq/db';
import { ObservationType } from '@siteiq/shared';
import { validateURLWithDNS } from './ssrf.js';

/**
 * Site-level Phase 2/3 evidence collectors:
 *  - TLS handshake + certificate inspection (Blueprint Phase 3)
 *  - HTTP -> HTTPS transport redirect check (Blueprint Phase 3)
 *  - Optional PageSpeed Insights lab (Lighthouse) + CrUX field metrics,
 *    kept separate from SiteIQ findings (Blueprint Phase 2)
 *
 * Every collector is SSRF-guarded and failure-tolerant: a failed check is
 * stored as an observation with an error, never thrown into the crawl.
 */

const TLS_TIMEOUT_MS = 8000;
const TRANSPORT_TIMEOUT_MS = 8000;
const PSI_TIMEOUT_MS = 45000;
const SITEIQ_USER_AGENT = 'SiteIQBot/0.1 (+https://github.com/Adityakarmakar1/capstone2026)';

export function isWeakTlsProtocol(protocol: string | null | undefined): boolean {
  if (!protocol) return false;
  return /^(SSLv|TLSv1(\.0|\.1)?$)/i.test(protocol.trim());
}

export function certificateDaysRemaining(validTo: string | null | undefined, now = new Date()): number | null {
  if (!validTo) return null;
  const expiry = new Date(validTo).getTime();
  if (!Number.isFinite(expiry)) return null;
  return Math.floor((expiry - now.getTime()) / 86_400_000);
}

function hostnameOf(url: URL): string {
  const raw = url.hostname.toLowerCase();
  return raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
}

async function storeObservation(scanId: unknown, type: ObservationType, payload: Record<string, unknown>) {
  try {
    await PageObservation.create({ pageId: null, scanId, type, payload, schemaVersion: 1 });
  } catch { /* non-fatal */ }
}

// ─── TLS ─────────────────────────────────────────────────

export interface TlsObservation {
  host: string;
  port: number;
  applicable: boolean;
  connected: boolean;
  error: string | null;
  authorized: boolean | null;
  authorizationError: string | null;
  hostnameMatches: boolean | null;
  protocol: string | null;
  cipher: string | null;
  certificate: {
    subject: string | null;
    issuer: string | null;
    subjectAltName: string | null;
    validFrom: string | null;
    validTo: string | null;
    daysRemaining: number | null;
    fingerprint256: string | null;
    serialNumber: string | null;
    selfSigned: boolean;
  } | null;
  checkedAt: string;
  source: 'tls_handshake';
}

export async function inspectTls(targetUrl: string): Promise<TlsObservation> {
  const url = new URL(targetUrl);
  const host = hostnameOf(url);
  const port = url.protocol === 'https:' && url.port ? parseInt(url.port, 10) : 443;
  const base: TlsObservation = {
    host,
    port,
    applicable: true,
    connected: false,
    error: null,
    authorized: null,
    authorizationError: null,
    hostnameMatches: null,
    protocol: null,
    cipher: null,
    certificate: null,
    checkedAt: new Date().toISOString(),
    source: 'tls_handshake',
  };

  const ssrf = await validateURLWithDNS(`https://${url.host}/`);
  if (!ssrf.valid || !ssrf.resolvedIPs?.length) {
    return { ...base, error: ssrf.reason ?? 'DNS validation failed' };
  }

  // Connect to the already-validated IP (not the hostname) so a DNS
  // rebinding between validation and connect cannot redirect the socket
  // to a private address. SNI / identity still use the real hostname.
  const connectHost = ssrf.resolvedIPs[0];
  const isIpHost = /^[0-9.]+$/.test(host) || host.includes(':');

  return new Promise<TlsObservation>((resolve) => {
    let settled = false;
    const finish = (value: TlsObservation) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };

    const socket = tls.connect({
      host: connectHost,
      port,
      servername: isIpHost ? undefined : host,
      rejectUnauthorized: false, // inspect, then judge — rules decide severity
      ALPNProtocols: ['http/1.1'],
      timeout: TLS_TIMEOUT_MS,
    });

    socket.once('secureConnect', () => {
      try {
        const cert = socket.getPeerCertificate(true);
        const identityError = isIpHost ? undefined : tls.checkServerIdentity(host, cert);
        const firstOf = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] ?? null : v ?? null);
        const subject = firstOf(cert.subject?.CN);
        const issuer = firstOf(cert.issuer?.CN) ?? firstOf(cert.issuer?.O);
        finish({
          ...base,
          connected: true,
          authorized: socket.authorized,
          authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
          hostnameMatches: isIpHost ? null : !identityError,
          protocol: socket.getProtocol(),
          cipher: socket.getCipher()?.name ?? null,
          certificate: {
            subject,
            issuer,
            subjectAltName: cert.subjectaltname ?? null,
            validFrom: cert.valid_from ?? null,
            validTo: cert.valid_to ?? null,
            daysRemaining: certificateDaysRemaining(cert.valid_to),
            fingerprint256: cert.fingerprint256 ?? null,
            serialNumber: cert.serialNumber ?? null,
            selfSigned: !!subject && subject === issuer,
          },
        });
      } catch (err) {
        finish({ ...base, connected: true, error: err instanceof Error ? err.message : 'TLS inspection failed' });
      } finally {
        socket.end();
      }
    });

    socket.once('timeout', () => {
      socket.destroy();
      finish({ ...base, error: `TLS handshake timed out after ${TLS_TIMEOUT_MS}ms` });
    });
    socket.once('error', (err) => {
      finish({ ...base, error: err.message });
    });
  });
}

// ─── HTTP -> HTTPS transport ─────────────────────────────

export interface TransportObservation {
  checkedUrl: string;
  targetProtocol: string;
  statusCode: number | null;
  location: string | null;
  redirectsToHttps: boolean;
  servesOverHttp: boolean;
  error: string | null;
  checkedAt: string;
  source: 'http_redirect_check';
}

export async function inspectTransport(targetUrl: string): Promise<TransportObservation> {
  const url = new URL(targetUrl);
  const httpUrl = new URL(targetUrl);
  httpUrl.protocol = 'http:';
  if (url.protocol === 'https:') httpUrl.port = '';
  httpUrl.pathname = '/';
  httpUrl.search = '';
  httpUrl.hash = '';

  const base: TransportObservation = {
    checkedUrl: httpUrl.toString(),
    targetProtocol: url.protocol.replace(':', ''),
    statusCode: null,
    location: null,
    redirectsToHttps: false,
    servesOverHttp: false,
    error: null,
    checkedAt: new Date().toISOString(),
    source: 'http_redirect_check',
  };

  const ssrf = await validateURLWithDNS(httpUrl.toString());
  if (!ssrf.valid) return { ...base, error: ssrf.reason ?? 'SSRF validation failed' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRANSPORT_TIMEOUT_MS);
  try {
    const res = await fetch(httpUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': SITEIQ_USER_AGENT },
    });
    const location = res.headers.get('location');
    let redirectsToHttps = false;
    if (location) {
      try {
        const dest = new URL(location, httpUrl);
        redirectsToHttps = dest.protocol === 'https:' && hostnameOf(dest) === hostnameOf(url);
      } catch { /* unparseable Location */ }
    }
    return {
      ...base,
      statusCode: res.status,
      location,
      redirectsToHttps,
      servesOverHttp: res.status >= 200 && res.status < 300,
    };
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : 'HTTP check failed' };
  } finally {
    clearTimeout(timer);
  }
}

// ─── External metrics (PageSpeed Insights / CrUX) ────────

export interface ExternalMetricsObservation {
  source: string;
  strategy: string;
  fetchedAt: string;
  lab: Record<string, unknown> | null;
  field: Record<string, unknown> | null;
  error: string | null;
}

/**
 * Fetch lab (Lighthouse via PageSpeed Insights) and field (CrUX) metrics.
 * Opt-in only: the caller decides based on scan config / env. Metrics are
 * stored as their own observation and labelled by source; analyzers do not
 * turn them into SiteIQ findings.
 */
export async function fetchExternalMetrics(targetUrl: string): Promise<ExternalMetricsObservation> {
  const fetchedAt = new Date().toISOString();
  const strategy = process.env.PAGESPEED_STRATEGY === 'desktop' ? 'desktop' : 'mobile';
  const base: ExternalMetricsObservation = {
    source: 'PageSpeed Insights',
    strategy,
    fetchedAt,
    lab: null,
    field: null,
    error: null,
  };

  const apiUrl = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  apiUrl.searchParams.set('url', targetUrl);
  apiUrl.searchParams.set('strategy', strategy);
  for (const category of ['performance', 'accessibility', 'best-practices', 'seo']) {
    apiUrl.searchParams.append('category', category);
  }
  if (process.env.PAGESPEED_API_KEY) {
    apiUrl.searchParams.set('key', process.env.PAGESPEED_API_KEY);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PSI_TIMEOUT_MS);
  try {
    const res = await fetch(apiUrl.toString(), { signal: controller.signal });
    if (!res.ok) {
      return { ...base, error: `PageSpeed Insights returned HTTP ${res.status}` };
    }
    const json = (await res.json()) as Record<string, any>;
    const lighthouse = json.lighthouseResult ?? {};
    const categories = lighthouse.categories ?? {};
    const audits = lighthouse.audits ?? {};
    const metric = (id: string) => audits[id]?.numericValue ?? null;

    const lab = {
      source: 'Lighthouse lab data via PageSpeed Insights',
      lighthouseVersion: lighthouse.lighthouseVersion ?? null,
      scores: Object.fromEntries(
        Object.entries(categories).map(([key, value]: [string, any]) => [
          key,
          typeof value?.score === 'number' ? Math.round(value.score * 100) : null,
        ])
      ),
      metrics: {
        firstContentfulPaintMs: metric('first-contentful-paint'),
        largestContentfulPaintMs: metric('largest-contentful-paint'),
        cumulativeLayoutShift: metric('cumulative-layout-shift'),
        totalBlockingTimeMs: metric('total-blocking-time'),
        speedIndexMs: metric('speed-index'),
      },
    };

    const fieldExperience = json.loadingExperience ?? json.originLoadingExperience ?? null;
    const field = fieldExperience
      ? {
          source: 'CrUX field data via PageSpeed Insights',
          overallCategory: fieldExperience.overall_category ?? null,
          metrics: Object.fromEntries(
            Object.entries(fieldExperience.metrics ?? {}).map(([key, value]: [string, any]) => [
              key,
              { percentile: value?.percentile ?? null, category: value?.category ?? null },
            ])
          ),
        }
      : null;

    return { ...base, lab, field };
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : 'PageSpeed Insights request failed' };
  } finally {
    clearTimeout(timer);
  }
}

export function externalMetricsEnabled(scanConfigEnabled?: boolean): boolean {
  return scanConfigEnabled === true || process.env.SITEIQ_EXTERNAL_METRICS === '1';
}

/**
 * Capture TLS + transport (+ optional external metrics) observations for a scan.
 */
export async function captureSiteSecurity(
  scanId: unknown,
  targetUrl: string,
  options: { externalMetrics?: boolean } = {}
): Promise<void> {
  const jobs: Array<Promise<void>> = [
    inspectTls(targetUrl).then((payload) =>
      storeObservation(scanId, ObservationType.TLS, payload as unknown as Record<string, unknown>)
    ),
    inspectTransport(targetUrl).then((payload) =>
      storeObservation(scanId, ObservationType.TRANSPORT, payload as unknown as Record<string, unknown>)
    ),
  ];

  if (externalMetricsEnabled(options.externalMetrics)) {
    jobs.push(
      fetchExternalMetrics(targetUrl).then((payload) =>
        storeObservation(scanId, ObservationType.EXTERNAL_METRICS, payload as unknown as Record<string, unknown>)
      )
    );
  }

  await Promise.allSettled(jobs);
}
