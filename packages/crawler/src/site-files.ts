import robotsParser from 'robots-parser';
import { PageObservation } from '@siteiq/db';
import { ObservationType } from '@siteiq/shared';
import { validateURLWithDNS } from './ssrf.js';

const SITEIQ_USER_AGENT = 'SiteIQBot/0.1 (+https://github.com/Adityakarmakar1/capstone2026)';
const MAX_ROBOTS_BYTES = 64 * 1024;
const MAX_SITEMAP_BYTES = 512 * 1024;
const MAX_CHILD_SITEMAPS = 5;
const MAX_SITEMAP_URLS = 2000;
const FETCH_TIMEOUT_MS = 8000;

export interface RobotsHandle {
  isAllowed(url: string): boolean;
  sitemaps: string[];
  crawlDelay: number | null;
}

export interface SiteFilesResult {
  robots: RobotsHandle | null;
  sitemapUrls: string[];
}

async function safeFetchText(url: string, maxBytes: number): Promise<{ status: number; text: string } | null> {
  const ssrf = await validateURLWithDNS(url);
  if (!ssrf.valid) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': SITEIQ_USER_AGENT, Accept: 'text/plain,application/xml,text/xml,*/*' },
      signal: controller.signal,
      redirect: 'follow',
    });

    // Re-check final URL after redirects
    if (res.url && res.url !== url) {
      const finalCheck = await validateURLWithDNS(res.url);
      if (!finalCheck.valid) return null;
    }

    const raw = await res.text();
    return {
      status: res.status,
      text: raw.slice(0, maxBytes),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractXmlLocs(xml: string, tagName: 'url' | 'sitemap'): string[] {
  const locs: string[] = [];
  const blockRegex = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const locRegex = /<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/i;

  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRegex.exec(xml)) !== null) {
    const locMatch = locRegex.exec(blockMatch[1]);
    if (locMatch?.[1]) {
      const candidate = locMatch[1].trim();
      if (candidate) locs.push(candidate);
    }
  }
  return locs;
}

/**
 * Fetch and store site-level robots.txt and sitemap.xml observations for a scan.
 */
export async function captureSiteFiles(
  scanId: unknown,
  targetUrl: string
): Promise<SiteFilesResult> {
  const origin = new URL(targetUrl).origin;
  const robotsUrl = `${origin}/robots.txt`;

  let robotsHandle: RobotsHandle | null = null;
  let sitemapCandidates: string[] = [];

  // ── 1. robots.txt ───────────────────────────────────────
  const robotsResp = await safeFetchText(robotsUrl, MAX_ROBOTS_BYTES);
  const robotsFound = !!robotsResp && robotsResp.status >= 200 && robotsResp.status < 300;
  let parsedSitemaps: string[] = [];
  let crawlDelay: number | null = null;

  if (robotsFound && robotsResp) {
    const parser = robotsParser(robotsUrl, robotsResp.text);
    parsedSitemaps = parser.getSitemaps() ?? [];
    crawlDelay = parser.getCrawlDelay('SiteIQBot') ?? parser.getCrawlDelay('*') ?? null;

    robotsHandle = {
      isAllowed: (url: string) => parser.isAllowed(url, 'SiteIQBot') ?? true,
      sitemaps: parsedSitemaps,
      crawlDelay,
    };
  }

  try {
    await PageObservation.create({
      pageId: null,
      scanId,
      type: ObservationType.ROBOTS_TXT,
      payload: {
        url: robotsUrl,
        found: robotsFound,
        statusCode: robotsResp?.status ?? null,
        sitemaps: parsedSitemaps,
        crawlDelay,
        rawText: robotsFound ? robotsResp?.text ?? '' : null,
      },
      schemaVersion: 1,
    });
  } catch { /* non-fatal */ }

  // ── 2. sitemap.xml (from robots.txt or default /sitemap.xml) ──
  sitemapCandidates = parsedSitemaps.length > 0
    ? parsedSitemaps.slice(0, MAX_CHILD_SITEMAPS)
    : [`${origin}/sitemap.xml`];

  const collectedUrls = new Set<string>();
  const sitemapsChecked: Array<{ url: string; statusCode: number | null; urlCount: number }> = [];
  const errors: Array<{ url: string; message: string }> = [];
  const visitedSitemaps = new Set<string>();
  const queue = [...sitemapCandidates];

  while (queue.length > 0 && visitedSitemaps.size < MAX_CHILD_SITEMAPS && collectedUrls.size < MAX_SITEMAP_URLS) {
    const smUrl = queue.shift()!;
    if (visitedSitemaps.has(smUrl)) continue;
    visitedSitemaps.add(smUrl);

    const smResp = await safeFetchText(smUrl, MAX_SITEMAP_BYTES);
    if (!smResp) {
      errors.push({ url: smUrl, message: 'Failed to fetch or blocked by SSRF guard' });
      sitemapsChecked.push({ url: smUrl, statusCode: null, urlCount: 0 });
      continue;
    }

    if (smResp.status < 200 || smResp.status >= 300) {
      sitemapsChecked.push({ url: smUrl, statusCode: smResp.status, urlCount: 0 });
      if (smResp.status !== 404) {
        errors.push({ url: smUrl, message: `HTTP ${smResp.status}` });
      }
      continue;
    }

    // Check if sitemap index
    const childSitemaps = extractXmlLocs(smResp.text, 'sitemap');
    for (const child of childSitemaps) {
      if (!visitedSitemaps.has(child) && queue.length + visitedSitemaps.size < MAX_CHILD_SITEMAPS) {
        queue.push(child);
      }
    }

    const pageUrls = extractXmlLocs(smResp.text, 'url');
    for (const u of pageUrls) {
      if (collectedUrls.size >= MAX_SITEMAP_URLS) break;
      collectedUrls.add(u);
    }

    sitemapsChecked.push({ url: smUrl, statusCode: smResp.status, urlCount: pageUrls.length });
  }

  const sitemapUrls = Array.from(collectedUrls);
  const sitemapFound = sitemapsChecked.some((s) => s.statusCode !== null && s.statusCode >= 200 && s.statusCode < 300);

  try {
    await PageObservation.create({
      pageId: null,
      scanId,
      type: ObservationType.SITEMAP,
      payload: {
        found: sitemapFound,
        sitemapsChecked,
        urls: sitemapUrls,
        totalUrls: sitemapUrls.length,
        errors,
      },
      schemaVersion: 1,
    });
  } catch { /* non-fatal */ }

  return {
    robots: robotsHandle,
    sitemapUrls,
  };
}
