import { chromium, type Browser, type BrowserContext, type Page as PlaywrightPage, type Route, type Request } from 'playwright';
import { Page, PageObservation, Scan, type IScan, type IScanConfig } from '@siteiq/db';
import { ScanStatus, PageStatus, PageErrorCode, ObservationType, type ScanStats } from '@siteiq/shared';
import { validateURLWithDNS, isBlockedNavigationScheme } from './ssrf.js';
import { normalizeUrl, isSameOrigin, isNavigableUrl, UrlDeduplicator, classifyLink } from './normalizer.js';
import { extractMeta, extractHeadings, extractLinks, extractImages, extractForms, extractScripts, extractStylesheets } from './extractors.js';

// ─── Types ───────────────────────────────────────────────

export interface CrawlResult {
  status: 'completed' | 'failed' | 'canceled';
  errorCode?: string;
  errorMessage?: string;
  stats: ScanStats;
}

interface NetworkRecord {
  url: string;
  resourceType: string;
  status: number | null;
  timing: number | null;
  transferSize: number | null;
  fromCache: boolean;
  method: string;
}

interface CrawlQueueItem {
  url: string;
  depth: number;
  discoveredFrom: string | null;
}

interface CrawlContext {
  scan: IScan;
  config: IScanConfig;
  browser: Browser;
  context: BrowserContext;
  dedup: UrlDeduplicator;
  queue: CrawlQueueItem[];
  abortSignal: AbortSignal;
  stats: ScanStats;
  startTime: number;
}

// ─── Constants ───────────────────────────────────────────

const MAX_RESPONSE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_REDIRECTS = 10;
const MAX_NETWORK_RECORDS_PER_PAGE = 200;
const MAX_LINKS_PER_PAGE = 500;
const NETWORK_IDLE_WAIT = 500;
const NETWORK_IDLE_CAP = 5000;
const DOM_STABILITY_WAIT = 300;
const DOM_STABILITY_CAP = 3000;

// ─── Main crawler ────────────────────────────────────────

export async function crawlSite(
  scan: IScan,
  abortController: AbortController,
  onProgress?: (stats: ScanStats) => void
): Promise<CrawlResult> {
  const config = scan.config;
  const stats: ScanStats = {
    pagesCrawled: 0,
    pagesQueued: 0,
    pagesFailed: 0,
    pagesSkipped: 0,
    terminatedBy: null,
    events: [],
  };

  const startTime = Date.now();
  let browser: Browser | null = null;

  const addEvent = (type: string, message: string, data?: Record<string, unknown>) => {
    stats.events.push({
      type,
      message,
      timestamp: new Date().toISOString(),
      data,
    });
  };

  try {
    addEvent('scan.started', `Crawling ${scan.targetUrl}`);

    // Validate target URL with DNS resolution
    const ssrfResult = await validateURLWithDNS(scan.targetUrl);
    if (!ssrfResult.valid) {
      addEvent('scan.blocked', `SSRF blocked: ${ssrfResult.reason}`);
      return {
        status: 'failed',
        errorCode: 'ssrf_blocked',
        errorMessage: ssrfResult.reason,
        stats,
      };
    }

    // Launch browser
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });

    addEvent('browser.launched', 'Chromium started');

    // Fresh incognito context per scan
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      javaScriptEnabled: true,
      ignoreHTTPSErrors: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
    });

    const dedup = new UrlDeduplicator(config.maxQueryVariantsPerPath);

    // Normalize and seed the queue
    const normalizedTarget = normalizeUrl(scan.targetUrl) || scan.targetUrl;
    const queue: CrawlQueueItem[] = [{ url: normalizedTarget, depth: 0, discoveredFrom: null }];
    dedup.markSeen(normalizedTarget);
    stats.pagesQueued = 1;

    const ctx: CrawlContext = {
      scan,
      config,
      browser,
      context,
      dedup,
      queue,
      abortSignal: abortController.signal,
      stats,
      startTime,
    };

    // Process queue with concurrency limit
    const concurrency = Math.min(config.concurrency, 4);
    let activeCount = 0;
    let queueIndex = 0;

    const processNext = async (): Promise<void> => {
      while (queueIndex < queue.length && stats.pagesCrawled + stats.pagesFailed + stats.pagesSkipped < config.maxPages) {
        // Check cancellation
        if (abortController.signal.aborted) {
          addEvent('scan.canceled', 'Cancellation requested');
          return;
        }

        // Check total timeout
        if (Date.now() - startTime >= config.totalTimeoutMs) {
          stats.terminatedBy = 'total_timeout';
          addEvent('scan.timeout', 'Total timeout reached', {
            elapsed: Date.now() - startTime,
            limit: config.totalTimeoutMs,
          });
          return;
        }

        // Check cancel_requested_at from DB
        const freshScan = await Scan.findById(scan._id).select('cancelRequestedAt').lean();
        if (freshScan?.cancelRequestedAt) {
          abortController.abort();
          addEvent('scan.canceled', 'Cancellation detected from DB');
          return;
        }

        if (activeCount >= concurrency) {
          await new Promise((r) => setTimeout(r, 100));
          continue;
        }

        const item = queue[queueIndex++];
        if (!item) break;

        activeCount++;
        try {
          await crawlPage(ctx, item, addEvent);
          onProgress?.(stats);
        } finally {
          activeCount--;
        }
      }
    };

    // Run crawl
    await processNext();

    // Wait for any in-flight pages to finish
    while (activeCount > 0) {
      await new Promise((r) => setTimeout(r, 100));
    }

    await context.close();

    // Determine final status
    if (abortController.signal.aborted) {
      addEvent('scan.completed', 'Scan canceled, partial results retained');
      return { status: 'canceled', stats };
    }

    if (stats.terminatedBy === 'total_timeout') {
      addEvent('scan.completed', `Scan completed (terminated by ${stats.terminatedBy})`, {
        pagesCrawled: stats.pagesCrawled,
      });
      return { status: 'completed', stats };
    }

    addEvent('scan.completed', `Scan completed successfully`, {
      pagesCrawled: stats.pagesCrawled,
      pagesFailed: stats.pagesFailed,
    });

    return { status: 'completed', stats };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    addEvent('scan.error', `Crawler error: ${message}`);
    return {
      status: 'failed',
      errorCode: 'internal_error',
      errorMessage: message,
      stats,
    };
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch { /* ignore cleanup errors */ }
    }
  }
}

// ─── Per-page crawl ──────────────────────────────────────

async function crawlPage(
  ctx: CrawlContext,
  item: CrawlQueueItem,
  addEvent: (type: string, message: string, data?: Record<string, unknown>) => void
): Promise<void> {
  const { config, context, dedup, queue, stats } = ctx;
  let page: PlaywrightPage | null = null;
  const pageStartTime = Date.now();
  const networkRecords: NetworkRecord[] = [];

  try {
    // SSRF check before navigation
    const ssrfResult = await validateURLWithDNS(item.url);
    if (!ssrfResult.valid) {
      await Page.create({
        scanId: ctx.scan._id,
        url: item.url,
        status: PageStatus.ERROR,
        errorCode: PageErrorCode.BLOCKED_SSRF,
        depth: item.depth,
        discoveredFrom: item.discoveredFrom,
      });
      stats.pagesFailed++;
      addEvent('page.blocked', `SSRF blocked: ${item.url}`, { reason: ssrfResult.reason });
      return;
    }

    page = await context.newPage();

    // Intercept requests for SSRF protection on every hop
    await page.route('**/*', async (route: Route, request: Request) => {
      const reqUrl = request.url();

      // Block non-HTTP schemes
      if (isBlockedNavigationScheme(reqUrl)) {
        await route.abort('blockedbyclient');
        return;
      }

      // SSRF check on every request (including subresources and redirects)
      const check = await validateURLWithDNS(reqUrl);
      if (!check.valid) {
        addEvent('request.blocked', `SSRF blocked subresource: ${reqUrl}`);
        await route.abort('blockedbyclient');
        return;
      }

      await route.continue();
    });

    // Track network requests
    let networkCount = 0;
    page.on('response', async (response) => {
      if (networkCount >= MAX_NETWORK_RECORDS_PER_PAGE) return;
      try {
        const timing = response.request().timing();
        networkRecords.push({
          url: response.url(),
          resourceType: response.request().resourceType(),
          status: response.status(),
          timing: timing?.responseEnd ?? null,
          transferSize: null, // Not always available
          fromCache: response.fromServiceWorker(),
          method: response.request().method(),
        });
        networkCount++;
      } catch { /* ignore */ }
    });

    // Capture cookies before navigation
    const cookiesBefore = await context.cookies();

    // Navigate with readiness strategy
    const readinessInfo = await navigateWithReadiness(page, item.url, config.navigationTimeoutMs);
    const loadMs = Date.now() - pageStartTime;

    // Get response info
    const response = readinessInfo.response;
    const statusCode = response?.status() ?? null;
    const finalUrl = page.url();

    // Check for HTTP errors
    let pageStatus: PageStatus = PageStatus.OK;
    let errorCode: string | null = null;

    if (statusCode && statusCode >= 400) {
      pageStatus = PageStatus.ERROR;
      errorCode = statusCode >= 500 ? PageErrorCode.HTTP_5XX : PageErrorCode.HTTP_4XX;
    }

    // Mark redirect target as seen (to avoid re-crawling)
    if (finalUrl !== item.url) {
      dedup.markRedirectTarget(finalUrl);
    }

    // Store page record
    const pageRecord = await Page.create({
      scanId: ctx.scan._id,
      url: item.url,
      finalUrl: finalUrl !== item.url ? finalUrl : null,
      statusCode,
      status: pageStatus,
      errorCode,
      depth: item.depth,
      discoveredFrom: item.discoveredFrom,
      loadMs,
    });

    if (pageStatus === PageStatus.ERROR) {
      stats.pagesFailed++;
    } else {
      stats.pagesCrawled++;
    }

    addEvent('page.captured', `Crawled ${item.url}`, {
      statusCode,
      loadMs,
      depth: item.depth,
      readiness: readinessInfo.condition,
    });

    // Extract and store observations
    if (pageStatus === PageStatus.OK) {
      await captureObservations(page, pageRecord._id, context, networkRecords, cookiesBefore);

      // Discover links and add to queue
      if (stats.pagesCrawled + stats.pagesFailed + stats.pagesSkipped < config.maxPages) {
        await discoverLinks(page, ctx, item, addEvent);
      }
    }

    // Get response headers observation
    if (response) {
      try {
        const headers = await response.allHeaders();
        await PageObservation.create({
          pageId: pageRecord._id,
          type: ObservationType.RESPONSE_HEADERS,
          payload: { headers },
          schemaVersion: 1,
        });
      } catch { /* ignore */ }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    let errorCodeValue: PageErrorCode = PageErrorCode.NET_ERROR;

    if (message.includes('Timeout') || message.includes('timeout')) {
      errorCodeValue = PageErrorCode.TIMEOUT;
    } else if (message.includes('ERR_NAME_NOT_RESOLVED') || message.includes('dns')) {
      errorCodeValue = PageErrorCode.DNS;
    }

    // Store failed page
    try {
      await Page.create({
        scanId: ctx.scan._id,
        url: item.url,
        status: PageStatus.ERROR,
        errorCode: errorCodeValue,
        depth: item.depth,
        discoveredFrom: item.discoveredFrom,
        loadMs: Date.now() - pageStartTime,
      });
    } catch { /* duplicate might exist */ }

    stats.pagesFailed++;
    addEvent('page.failed', `Failed: ${item.url}`, { error: message, errorCode: errorCodeValue });
  } finally {
    if (page) {
      try { await page.close(); } catch { /* ignore */ }
    }
  }
}

// ─── Readiness strategy ─────────────────────────────────

interface ReadinessResult {
  response: Awaited<ReturnType<PlaywrightPage['goto']>>;
  condition: string;
}

async function navigateWithReadiness(
  page: PlaywrightPage,
  url: string,
  timeoutMs: number
): Promise<ReadinessResult> {
  // Step 1: Navigate with domcontentloaded
  const response = await page.goto(url, {
    waitUntil: 'domcontentloaded',
    timeout: timeoutMs,
  });

  let condition = 'domcontentloaded';

  // Step 2: Wait for load event (with cap)
  try {
    await page.waitForLoadState('load', { timeout: Math.min(timeoutMs, 10000) });
    condition = 'load';
  } catch { /* cap exceeded */ }

  // Step 3: Network idle wait (no in-flight requests for 500ms, capped at 5s)
  try {
    await page.waitForLoadState('networkidle', { timeout: NETWORK_IDLE_CAP });
    condition = 'networkidle';
  } catch { /* cap exceeded */ }

  // Step 4: DOM stability check (no mutations for 300ms, capped at 3s)
  try {
    await page.evaluate((stabilityWait: number) => {
      return new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout>;
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            observer.disconnect();
            resolve();
          }, stabilityWait);
        });
        observer.observe(document.body || document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
        });
        timer = setTimeout(() => {
          observer.disconnect();
          resolve();
        }, stabilityWait);
      });
    }, DOM_STABILITY_WAIT);
    condition = 'dom_stable';
  } catch { /* cap exceeded */ }

  return { response, condition };
}

// ─── Observation capture ─────────────────────────────────

async function captureObservations(
  page: PlaywrightPage,
  pageId: unknown,
  context: BrowserContext,
  networkRecords: NetworkRecord[],
  cookiesBefore: Array<{ name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite: string; expires: number }>
): Promise<void> {
  const observations = [];

  try {
    const meta = await extractMeta(page);
    observations.push({ pageId, type: ObservationType.META, payload: meta, schemaVersion: 1 });
  } catch { /* non-fatal */ }

  try {
    const headings = await extractHeadings(page);
    observations.push({ pageId, type: ObservationType.HEADINGS, payload: headings, schemaVersion: 1 });
  } catch { /* non-fatal */ }

  try {
    const links = await extractLinks(page, MAX_LINKS_PER_PAGE);
    observations.push({ pageId, type: ObservationType.LINKS, payload: links, schemaVersion: 1 });
  } catch { /* non-fatal */ }

  try {
    const images = await extractImages(page);
    observations.push({ pageId, type: ObservationType.IMAGES, payload: images, schemaVersion: 1 });
  } catch { /* non-fatal */ }

  try {
    const forms = await extractForms(page);
    observations.push({ pageId, type: ObservationType.FORMS, payload: forms, schemaVersion: 1 });
  } catch { /* non-fatal */ }

  try {
    const scripts = await extractScripts(page);
    observations.push({ pageId, type: ObservationType.SCRIPTS, payload: scripts, schemaVersion: 1 });
  } catch { /* non-fatal */ }

  try {
    const stylesheets = await extractStylesheets(page);
    observations.push({ pageId, type: ObservationType.STYLESHEETS, payload: stylesheets, schemaVersion: 1 });
  } catch { /* non-fatal */ }

  // Network requests
  if (networkRecords.length > 0) {
    observations.push({
      pageId,
      type: ObservationType.NETWORK_REQUESTS,
      payload: { requests: networkRecords.slice(0, MAX_NETWORK_RECORDS_PER_PAGE) },
      schemaVersion: 1,
    });
  }

  // Cookies (captured raw for Phase 3 insecure-cookie rule)
  try {
    const cookiesAfter = await context.cookies();
    const allCookies = [...cookiesBefore, ...cookiesAfter];
    const uniqueCookies = Array.from(
      new Map(allCookies.map((c) => [`${c.name}:${c.domain}:${c.path}`, c])).values()
    );
    if (uniqueCookies.length > 0) {
      observations.push({
        pageId,
        type: ObservationType.COOKIES,
        payload: {
          cookies: uniqueCookies.map((c) => ({
            name: c.name,
            domain: c.domain,
            path: c.path,
            secure: c.secure,
            httpOnly: c.httpOnly,
            sameSite: c.sameSite,
            expires: c.expires,
          })),
        },
        schemaVersion: 1,
      });
    }
  } catch { /* non-fatal */ }

  // Bulk insert all observations
  if (observations.length > 0) {
    await PageObservation.insertMany(observations);
  }
}

// ─── Link discovery ──────────────────────────────────────

async function discoverLinks(
  page: PlaywrightPage,
  ctx: CrawlContext,
  parentItem: CrawlQueueItem,
  addEvent: (type: string, message: string, data?: Record<string, unknown>) => void
): Promise<void> {
  try {
    const linkData = await extractLinks(page, MAX_LINKS_PER_PAGE);
    const targetOrigin = new URL(ctx.scan.targetUrl).origin;
    let discovered = 0;

    for (const link of linkData.links) {
      if (!isNavigableUrl(link.href)) continue;
      if (!isSameOrigin(link.href, targetOrigin)) continue;

      const normalized = normalizeUrl(
        link.href,
        page.url(),
        ctx.config.queryStringPolicy as any,
        ctx.config.maxQueryVariantsPerPath
      );
      if (!normalized) continue;

      const skipReason = ctx.dedup.shouldSkip(normalized);
      if (skipReason) {
        if (skipReason === 'query_explosion') {
          ctx.stats.pagesSkipped++;
        }
        continue;
      }

      ctx.dedup.markSeen(normalized);
      ctx.queue.push({
        url: normalized,
        depth: parentItem.depth + 1,
        discoveredFrom: parentItem.url,
      });
      ctx.stats.pagesQueued++;
      discovered++;
    }

    if (discovered > 0) {
      addEvent('links.discovered', `Found ${discovered} new links on ${parentItem.url}`, {
        depth: parentItem.depth,
      });
    }
  } catch { /* non-fatal */ }
}
