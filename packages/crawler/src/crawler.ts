import { chromium, type Browser, type BrowserContext, type Page as PlaywrightPage, type Route, type Request } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { Page, PageObservation, Scan, type IScan, type IScanConfig, type IExtractorError } from '@siteiq/db';
import { PageStatus, PageErrorCode, ObservationType, type ScanStats } from '@siteiq/shared';
import { validateURLWithDNS, isBlockedNavigationScheme } from './ssrf.js';
import { normalizeUrl, isSameOrigin, isNavigableUrl, UrlDeduplicator } from './normalizer.js';
import { extractMeta, extractHeadings, extractLinks, extractImages, extractForms, extractScripts, extractStylesheets, extractContent, extractUx, extractEcommerce } from './extractors.js';
import { captureSiteFiles, type RobotsHandle } from './site-files.js';
import { parseEcommerceObservation } from './ecommerce.js';
import { captureSiteSecurity } from './site-security.js';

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

interface ConsoleSignalState {
  errors: Array<{ text: string; location?: string }>;
  warnings: Array<{ text: string; location?: string }>;
  pageErrors: Array<{ message: string }>;
  failedRequests: Array<{ url: string; resourceType: string; errorText: string }>;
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
  robots: RobotsHandle | null;
  flushAtomic: (
    inc: Partial<Record<'pagesCrawled' | 'pagesQueued' | 'pagesFailed' | 'pagesSkipped', number>>,
    newEvents?: Array<{ type: string; message: string; timestamp: string; data?: Record<string, unknown> }>,
    terminatedBy?: string | null
  ) => Promise<void>;
}

// ─── Constants ───────────────────────────────────────────

const MAX_RESPONSE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_REDIRECTS = 10;
const MAX_NETWORK_RECORDS_PER_PAGE = 200;
const MAX_LINKS_PER_PAGE = 500;
const MAX_CONSOLE_ENTRIES = 100;
const MAX_PAGE_ERRORS = 50;
const MAX_EVENTS_STORED = 200;
const BROWSER_CLOSE_TIMEOUT_MS = 5000;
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
    pagesCrawled: scan.stats?.pagesCrawled ?? 0,
    pagesQueued: scan.stats?.pagesQueued ?? 0,
    pagesFailed: scan.stats?.pagesFailed ?? 0,
    pagesSkipped: scan.stats?.pagesSkipped ?? 0,
    terminatedBy: scan.stats?.terminatedBy ?? null,
    events: Array.isArray(scan.stats?.events) ? [...(scan.stats.events as any)] : [],
  };

  const pendingEvents: Array<{ type: string; message: string; timestamp: string; data?: Record<string, unknown> }> = [];
  const startTime = Date.now();
  let browser: Browser | null = null;

  const addEvent = (type: string, message: string, data?: Record<string, unknown>) => {
    const ev = {
      type,
      message,
      timestamp: new Date().toISOString(),
      data,
    };
    stats.events.push(ev);
    if (stats.events.length > MAX_EVENTS_STORED) {
      stats.events.splice(0, stats.events.length - MAX_EVENTS_STORED);
    }
    pendingEvents.push(ev);
  };

  const flushAtomic = async (
    inc: Partial<Record<'pagesCrawled' | 'pagesQueued' | 'pagesFailed' | 'pagesSkipped', number>>,
    extraEvents: typeof pendingEvents = [],
    terminatedBy?: string | null
  ) => {
    const eventsToPush = pendingEvents.splice(0, pendingEvents.length).concat(extraEvents);
    const update: Record<string, unknown> = {};

    const incFields: Record<string, number> = {};
    for (const [k, v] of Object.entries(inc)) {
      if (typeof v === 'number' && v !== 0) {
        incFields[`stats.${k}`] = v;
      }
    }
    if (Object.keys(incFields).length > 0) {
      update.$inc = incFields;
    }
    if (terminatedBy !== undefined) {
      update.$set = { 'stats.terminatedBy': terminatedBy };
    }
    if (eventsToPush.length > 0) {
      update.$push = {
        'stats.events': {
          $each: eventsToPush,
          $slice: -MAX_EVENTS_STORED,
        },
      };
    }

    if (Object.keys(update).length > 0) {
      try {
        await Scan.findByIdAndUpdate(scan._id, update);
      } catch { /* non-fatal */ }
    }
    onProgress?.(stats);
  };

  try {
    addEvent('scan.started', `Crawling ${scan.targetUrl}`);

    // Validate target URL with DNS resolution
    const ssrfResult = await validateURLWithDNS(scan.targetUrl);
    if (!ssrfResult.valid) {
      addEvent('scan.blocked', `SSRF blocked: ${ssrfResult.reason}`);
      await flushAtomic({}, [], null);
      return {
        status: 'failed',
        errorCode: 'ssrf_blocked',
        errorMessage: ssrfResult.reason,
        stats,
      };
    }

    // Capture site-level robots.txt & sitemap.xml (unless already captured on prior attempt)
    const existingSiteObs = await PageObservation.findOne({
      scanId: scan._id,
      type: ObservationType.ROBOTS_TXT,
    }).lean();
    let robots: RobotsHandle | null = null;
    const existingTlsObs = await PageObservation.findOne({
      scanId: scan._id,
      type: ObservationType.TLS,
    }).lean();
    const siteJobs: Array<Promise<void>> = [];
    if (!existingSiteObs) {
      siteJobs.push(
        captureSiteFiles(scan._id, scan.targetUrl).then((siteFiles) => {
          robots = siteFiles.robots;
          if (siteFiles.sitemapUrls.length > 0) {
            addEvent('sitemap.captured', `Discovered ${siteFiles.sitemapUrls.length} URLs in sitemap`);
          }
        })
      );
    }
    if (!existingTlsObs) {
      // Phase 2/3 site evidence: TLS, HTTP->HTTPS transport, optional
      // PageSpeed/CrUX metrics. Runs alongside site-files capture.
      siteJobs.push(
        captureSiteSecurity(scan._id, scan.targetUrl, {
          externalMetrics: (config as { externalMetrics?: boolean }).externalMetrics,
        })
      );
    }
    await Promise.allSettled(siteJobs);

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

    // Idempotent retry support: seed dedup with already-persisted Page URLs for this scan
    const existingPages = await Page.find({ scanId: scan._id }).select('url').lean();
    for (const ep of existingPages) {
      dedup.markSeen(ep.url);
    }

    // Normalize and seed the queue
    const normalizedTarget = normalizeUrl(scan.targetUrl) || scan.targetUrl;
    const queue: CrawlQueueItem[] = [];
    if (!dedup.shouldSkip(normalizedTarget)) {
      queue.push({ url: normalizedTarget, depth: 0, discoveredFrom: null });
      dedup.markSeen(normalizedTarget);
      stats.pagesQueued++;
      await flushAtomic({ pagesQueued: 1 });
    } else {
      addEvent('scan.resumed', `Resuming scan; skipping ${existingPages.length} already-crawled pages`);
      await flushAtomic({});
    }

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
      robots,
      flushAtomic,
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
          await flushAtomic({}, [], 'total_timeout');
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
      await flushAtomic({});
      return { status: 'canceled', stats };
    }

    if (stats.terminatedBy === 'total_timeout') {
      addEvent('scan.completed', `Scan completed (terminated by ${stats.terminatedBy})`, {
        pagesCrawled: stats.pagesCrawled,
      });
      await flushAtomic({}, [], 'total_timeout');
      return { status: 'completed', stats };
    }

    addEvent('scan.completed', `Scan completed successfully`, {
      pagesCrawled: stats.pagesCrawled,
      pagesFailed: stats.pagesFailed,
    });
    await flushAtomic({});

    return { status: 'completed', stats };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    addEvent('scan.error', `Crawler error: ${message}`);
    await flushAtomic({});
    return {
      status: 'failed',
      errorCode: 'internal_error',
      errorMessage: message,
      stats,
    };
  } finally {
    if (browser) {
      try {
        await Promise.race([
          browser.close(),
          new Promise((resolve) => setTimeout(resolve, BROWSER_CLOSE_TIMEOUT_MS)),
        ]);
      } catch { /* ignore cleanup errors */ }
    }
  }
}

// ─── Per-page crawl ──────────────────────────────────────

async function createPageIdempotent(doc: Record<string, unknown>) {
  try {
    return await Page.create(doc);
  } catch (err: any) {
    if (err?.code === 11000) {
      return null;
    }
    throw err;
  }
}

async function crawlPage(
  ctx: CrawlContext,
  item: CrawlQueueItem,
  addEvent: (type: string, message: string, data?: Record<string, unknown>) => void
): Promise<void> {
  const { config, context, dedup, stats, robots, flushAtomic } = ctx;
  let page: PlaywrightPage | null = null;
  const pageStartTime = Date.now();
  const networkRecords: NetworkRecord[] = [];
  const consoleState: ConsoleSignalState = {
    errors: [],
    warnings: [],
    pageErrors: [],
    failedRequests: [],
  };

  try {
    // robots.txt check
    if (config.respectRobotsTxt && robots && !robots.isAllowed(item.url)) {
      const skipped = await createPageIdempotent({
        scanId: ctx.scan._id,
        url: item.url,
        status: PageStatus.SKIPPED,
        errorCode: 'robots_disallowed',
        depth: item.depth,
        discoveredFrom: item.discoveredFrom,
      });
      if (skipped) {
        stats.pagesSkipped++;
        addEvent('page.skipped', `Disallowed by robots.txt: ${item.url}`);
        await flushAtomic({ pagesSkipped: 1 });
      }
      return;
    }

    // SSRF check before navigation
    const ssrfResult = await validateURLWithDNS(item.url);
    if (!ssrfResult.valid) {
      const created = await createPageIdempotent({
        scanId: ctx.scan._id,
        url: item.url,
        status: PageStatus.ERROR,
        errorCode: PageErrorCode.BLOCKED_SSRF,
        depth: item.depth,
        discoveredFrom: item.discoveredFrom,
      });
      if (created) {
        stats.pagesFailed++;
        addEvent('page.blocked', `SSRF blocked: ${item.url}`, { reason: ssrfResult.reason });
        await flushAtomic({ pagesFailed: 1 });
      }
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

    // Track console errors / warnings, uncaught page errors, and failed requests
    page.on('console', (msg) => {
      try {
        const type = msg.type();
        if (type === 'error' && consoleState.errors.length < MAX_CONSOLE_ENTRIES) {
          const loc = msg.location();
          consoleState.errors.push({
            text: msg.text().slice(0, 500),
            location: loc?.url ? `${loc.url}:${loc.lineNumber}` : undefined,
          });
        } else if (type === 'warning' && consoleState.warnings.length < MAX_CONSOLE_ENTRIES) {
          const loc = msg.location();
          consoleState.warnings.push({
            text: msg.text().slice(0, 500),
            location: loc?.url ? `${loc.url}:${loc.lineNumber}` : undefined,
          });
        }
      } catch { /* ignore */ }
    });

    page.on('pageerror', (err) => {
      if (consoleState.pageErrors.length < MAX_PAGE_ERRORS) {
        consoleState.pageErrors.push({ message: (err?.message || String(err)).slice(0, 500) });
      }
    });

    page.on('requestfailed', (req) => {
      if (consoleState.failedRequests.length < MAX_CONSOLE_ENTRIES) {
        consoleState.failedRequests.push({
          url: req.url(),
          resourceType: req.resourceType(),
          errorText: req.failure()?.errorText || 'failed',
        });
      }
    });

    // Track network requests
    let networkCount = 0;
    page.on('response', async (response) => {
      if (networkCount >= MAX_NETWORK_RECORDS_PER_PAGE) return;
      try {
        const timing = response.request().timing();
        const contentLen = await response.headerValue('content-length');
        const parsedSize = contentLen ? parseInt(contentLen, 10) : NaN;
        networkRecords.push({
          url: response.url(),
          resourceType: response.request().resourceType(),
          status: response.status(),
          timing: timing?.responseEnd ?? null,
          transferSize: Number.isFinite(parsedSize) ? parsedSize : null,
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
    const contentType = response ? (await response.headerValue('content-type')) || '' : '';

    // Check for HTTP errors or non-HTML resources
    let pageStatus: PageStatus = PageStatus.OK;
    let errorCode: string | null = null;

    if (statusCode && statusCode >= 400) {
      pageStatus = PageStatus.ERROR;
      errorCode = statusCode >= 500 ? PageErrorCode.HTTP_5XX : PageErrorCode.HTTP_4XX;
    } else if (
      contentType &&
      !contentType.toLowerCase().includes('text/html') &&
      !contentType.toLowerCase().includes('application/xhtml+xml')
    ) {
      pageStatus = PageStatus.SKIPPED;
      errorCode = 'non_html';
    }

    // Mark redirect target as seen (to avoid re-crawling)
    if (finalUrl !== item.url) {
      dedup.markRedirectTarget(finalUrl);
    }

    // Store page record idempotently
    const pageRecord = await createPageIdempotent({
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

    if (!pageRecord) {
      // Already crawled in a previous attempt
      return;
    }

    const incDelta: Partial<Record<'pagesCrawled' | 'pagesFailed' | 'pagesSkipped', number>> = {};
    if (pageStatus === PageStatus.ERROR) {
      stats.pagesFailed++;
      incDelta.pagesFailed = 1;
    } else if (pageStatus === PageStatus.SKIPPED) {
      stats.pagesSkipped++;
      incDelta.pagesSkipped = 1;
    } else {
      stats.pagesCrawled++;
      incDelta.pagesCrawled = 1;
    }

    addEvent('page.captured', `Crawled ${item.url}`, {
      statusCode,
      loadMs,
      depth: item.depth,
      readiness: readinessInfo.condition,
    });

    // Extract and store observations (isolated per extractor)
    if (pageStatus === PageStatus.OK) {
      const extractorErrors = await captureObservations(
        page,
        pageRecord._id,
        ctx.scan._id,
        context,
        networkRecords,
        cookiesBefore,
        consoleState
      );

      if (extractorErrors.length > 0) {
        try {
          await Page.findByIdAndUpdate(pageRecord._id, { extractorErrors });
        } catch { /* non-fatal */ }
      }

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
          scanId: ctx.scan._id,
          type: ObservationType.RESPONSE_HEADERS,
          payload: { headers },
          schemaVersion: 1,
        });
      } catch { /* ignore */ }
    }

    await flushAtomic(incDelta);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    let errorCodeValue: PageErrorCode = PageErrorCode.NET_ERROR;

    if (message.includes('Timeout') || message.includes('timeout')) {
      errorCodeValue = PageErrorCode.TIMEOUT;
    } else if (message.includes('ERR_NAME_NOT_RESOLVED') || message.includes('dns')) {
      errorCodeValue = PageErrorCode.DNS;
    }

    // Store failed page idempotently
    const created = await createPageIdempotent({
      scanId: ctx.scan._id,
      url: item.url,
      status: PageStatus.ERROR,
      errorCode: errorCodeValue,
      depth: item.depth,
      discoveredFrom: item.discoveredFrom,
      loadMs: Date.now() - pageStartTime,
    });

    if (created) {
      stats.pagesFailed++;
      addEvent('page.failed', `Failed: ${item.url}`, { error: message, errorCode: errorCodeValue });
      await flushAtomic({ pagesFailed: 1 });
    }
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
  scanId: unknown,
  context: BrowserContext,
  networkRecords: NetworkRecord[],
  cookiesBefore: Array<{ name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite: string; expires: number }>,
  consoleState: ConsoleSignalState
): Promise<IExtractorError[]> {
  const observations: Array<{ pageId: unknown; scanId: unknown; type: ObservationType; payload: Record<string, unknown>; schemaVersion: number }> = [];
  const extractorErrors: IExtractorError[] = [];

  const runExtractor = async (name: string, type: ObservationType, fn: () => Promise<Record<string, unknown>>) => {
    try {
      const payload = await fn();
      observations.push({ pageId, scanId, type, payload, schemaVersion: 1 });
    } catch (err) {
      extractorErrors.push({
        extractor: name,
        message: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      });
    }
  };

  await runExtractor('meta', ObservationType.META, () => extractMeta(page));
  await runExtractor('headings', ObservationType.HEADINGS, () => extractHeadings(page));
  await runExtractor('links', ObservationType.LINKS, () => extractLinks(page, MAX_LINKS_PER_PAGE));
  await runExtractor('images', ObservationType.IMAGES, () => extractImages(page));
  await runExtractor('forms', ObservationType.FORMS, () => extractForms(page));
  await runExtractor('scripts', ObservationType.SCRIPTS, () => extractScripts(page));
  await runExtractor('stylesheets', ObservationType.STYLESHEETS, () => extractStylesheets(page));
  await runExtractor('content', ObservationType.CONTENT, () => extractContent(page));
  await runExtractor('ux', ObservationType.UX, () => extractUx(page));
  await runExtractor('ecommerce', ObservationType.ECOMMERCE, async () => parseEcommerceObservation(await extractEcommerce(page), page.url()));

  // Network requests
  if (networkRecords.length > 0) {
    observations.push({
      pageId,
      scanId,
      type: ObservationType.NETWORK_REQUESTS,
      payload: { requests: networkRecords.slice(0, MAX_NETWORK_RECORDS_PER_PAGE) },
      schemaVersion: 1,
    });
  }

  // Console errors, page errors & failed requests
  observations.push({
    pageId,
    scanId,
    type: ObservationType.CONSOLE,
    payload: {
      errors: consoleState.errors,
      warnings: consoleState.warnings,
      pageErrors: consoleState.pageErrors,
      failedRequests: consoleState.failedRequests,
    },
    schemaVersion: 1,
  });

  // Cookies (captured raw for insecure-cookie rule)
  await runExtractor('cookies', ObservationType.COOKIES, async () => {
    const cookiesAfter = await context.cookies();
    const allCookies = [...cookiesBefore, ...cookiesAfter];
    const uniqueCookies = Array.from(
      new Map(allCookies.map((c) => [`${c.name}:${c.domain}:${c.path}`, c])).values()
    );
    return {
      cookies: uniqueCookies.map((c) => ({
        name: c.name,
        domain: c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expires: c.expires,
      })),
    };
  });

  // 11th observation type: axe-core accessibility scan
  await runExtractor('accessibility', ObservationType.ACCESSIBILITY, async () => {
    const results = await new AxeBuilder({ page }).analyze();
    return {
      violations: results.violations.map((v) => ({
        id: v.id,
        impact: v.impact ?? 'moderate',
        description: v.description,
        help: v.help,
        helpUrl: v.helpUrl,
        tags: v.tags,
        nodes: v.nodes.slice(0, 10).map((n) => ({
          html: n.html.slice(0, 300),
          target: n.target,
          failureSummary: n.failureSummary,
        })),
      })),
      passesCount: results.passes.length,
      incompleteCount: results.incomplete.length,
      inapplicableCount: results.inapplicable.length,
    };
  });

  // Bulk insert all observations (ordered: false so one oversized doc wouldn't block others)
  if (observations.length > 0) {
    await PageObservation.insertMany(observations, { ordered: false });
  }

  return extractorErrors;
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
    let skippedDelta = 0;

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

      if (ctx.config.respectRobotsTxt && ctx.robots && !ctx.robots.isAllowed(normalized)) {
        continue;
      }

      const skipReason = ctx.dedup.shouldSkip(normalized);
      if (skipReason) {
        if (skipReason === 'query_explosion') {
          ctx.stats.pagesSkipped++;
          skippedDelta++;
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

    if (discovered > 0 || skippedDelta > 0) {
      if (discovered > 0) {
        addEvent('links.discovered', `Found ${discovered} new links on ${parentItem.url}`, {
          depth: parentItem.depth,
        });
      }
      await ctx.flushAtomic({ pagesQueued: discovered, pagesSkipped: skippedDelta });
    }
  } catch { /* non-fatal */ }
}
