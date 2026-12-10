import {
  Category,
  ObservationType,
  PageStatus,
  Severity,
  type Rule,
  type RuleContext,
  type RuleFindingInput,
} from '@siteiq/shared';
import { buildFinding, getHeader, getPageObservation } from '../helpers.js';

// ─── 1. Oversized Images ─────────────────────────────────
export const oversizedImageRule: Rule = {
  metadata: {
    id: 'perf.image.oversized',
    name: 'Oversized image served relative to rendered dimensions',
    category: Category.PERFORMANCE,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Serving images much larger than their rendered dimensions wastes bandwidth and slows Largest Contentful Paint (LCP).',
    remediation: 'Resize images to match their display dimensions and use responsive srcset/sizes with modern formats (WebP/AVIF).',
    docsUrl: 'https://web.dev/articles/serve-responsive-images',
    codeExample: '<img src="hero-400.webp" srcset="hero-400.webp 400w, hero-800.webp 800w" sizes="(max-width: 600px) 400px, 800px" alt="..." />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.IMAGES);
      if (!obs) continue;
      const images = (obs.payload.images as Array<{
        src: string;
        naturalWidth: number;
        naturalHeight: number;
        renderedWidth: number;
        renderedHeight: number;
      }>) ?? [];

      for (const img of images) {
        if (img.naturalWidth > 400 && img.renderedWidth > 0 && img.naturalWidth > img.renderedWidth * 2) {
          out.push(buildFinding(this.metadata, {
            description: `Image ${img.src} is ${img.naturalWidth}x${img.naturalHeight}px natively but rendered at ${img.renderedWidth}x${img.renderedHeight}px.`,
            evidence: {
              observationId: obs.id,
              type: ObservationType.IMAGES,
              excerpt: `${img.naturalWidth}x${img.naturalHeight} -> ${img.renderedWidth}x${img.renderedHeight}`,
              data: {
                src: img.src,
                naturalWidth: img.naturalWidth,
                naturalHeight: img.naturalHeight,
                renderedWidth: img.renderedWidth,
                renderedHeight: img.renderedHeight,
              },
            },
            page,
            fingerprintKey: `oversized-img:${img.src}`,
          }));
        }
      }
    }
    return out;
  },
};

// ─── 2. Slow Page Response ───────────────────────────────
export const slowResponseRule: Rule = {
  metadata: {
    id: 'perf.response.slow',
    name: 'Slow page load time (>= 2.5s)',
    category: Category.PERFORMANCE,
    defaultSeverity: Severity.LOW,
    rationale: 'Slow page loads degrade user experience, increase bounce rates, and hurt Core Web Vitals.',
    remediation: 'Optimize server response time (TTFB), enable caching/compression, and defer non-critical assets.',
    docsUrl: 'https://web.dev/articles/ttfb',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK || page.loadMs == null) continue;
      if (page.loadMs >= 2500) {
        out.push(buildFinding(this.metadata, {
          severity: page.loadMs >= 5000 ? Severity.MEDIUM : Severity.LOW,
          description: `Page ${page.url} took ${page.loadMs}ms to reach readiness.`,
          evidence: {
            type: 'page',
            excerpt: `loadMs: ${page.loadMs}ms`,
            data: { url: page.url, loadMs: page.loadMs },
          },
          page,
          fingerprintKey: `slow-page:${page.url}`,
        }));
      }
    }
    return out;
  },
};

// ─── 3. Render-blocking Scripts ──────────────────────────
export const renderBlockingScriptsRule: Rule = {
  metadata: {
    id: 'perf.scripts.render-blocking',
    name: 'External scripts without async or defer',
    category: Category.PERFORMANCE,
    defaultSeverity: Severity.LOW,
    rationale: 'Synchronous external <script> tags block HTML parsing and delay First Contentful Paint.',
    remediation: 'Add defer or async (or type="module") to external script tags where appropriate.',
    docsUrl: 'https://web.dev/articles/render-blocking-resources',
    codeExample: '<script src="/app.js" defer></script>',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.SCRIPTS);
      if (!obs) continue;
      const scripts = (obs.payload.scripts as Array<{ src: string | null; isInline: boolean; async: boolean; defer: boolean; type: string | null }>) ?? [];
      const blocking = scripts.filter((s) => !s.isInline && s.src && !s.async && !s.defer && s.type !== 'module');

      if (blocking.length > 0) {
        out.push(buildFinding(this.metadata, {
          description: `${blocking.length} external script(s) on ${page.url} lack async/defer.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.SCRIPTS,
            excerpt: blocking.slice(0, 3).map((b) => b.src).join(', '),
            data: { count: blocking.length, scripts: blocking.slice(0, 5).map((b) => b.src) },
          },
          page,
          fingerprintKey: 'site:render-blocking-scripts',
        }));
      }
    }
    return out;
  },
};

// ─── 4. Heavy Page Weight / Request Count ────────────────
export const heavyPageRule: Rule = {
  metadata: {
    id: 'perf.page.heavy',
    name: 'High network request count or transfer size',
    category: Category.PERFORMANCE,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Excessive HTTP requests and large transfer payloads increase latency on mobile and metered networks.',
    remediation: 'Bundle/tree-shake JavaScript, compress assets, lazy-load below-the-fold images, and prune unused third-party tags.',
    docsUrl: 'https://web.dev/articles/reduce-network-payloads-using-text-compression',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.NETWORK_REQUESTS);
      if (!obs) continue;
      const requests = (obs.payload.requests as Array<{ transferSize: number | null }>) ?? [];
      const totalBytes = requests.reduce((sum, r) => sum + (r.transferSize || 0), 0);

      if (requests.length > 60 || totalBytes > 1.5 * 1024 * 1024) {
        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} triggered ${requests.length} requests (${Math.round(totalBytes / 1024)} KB tracked).`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.NETWORK_REQUESTS,
            excerpt: `${requests.length} requests, ${Math.round(totalBytes / 1024)} KB`,
            data: { requestCount: requests.length, totalBytes },
          },
          page,
          fingerprintKey: `heavy-page:${page.url}`,
        }));
      }
    }
    return out;
  },
};

// ─── 5. Missing Response Compression ─────────────────────
export const missingCompressionRule: Rule = {
  metadata: {
    id: 'perf.headers.no-compression',
    name: 'HTML response served without gzip/brotli compression',
    category: Category.PERFORMANCE,
    defaultSeverity: Severity.LOW,
    rationale: 'Text compression (br or gzip) typically shrinks HTML/CSS/JS payloads by 60–80%.',
    remediation: 'Enable Brotli (br) or gzip compression in your reverse proxy or web server.',
    docsUrl: 'https://web.dev/articles/reduce-network-payloads-using-text-compression',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      // Skip local 127.0.0.1 fixture noise unless headers exist with large content-length
      const obs = getPageObservation(page, ObservationType.RESPONSE_HEADERS);
      if (!obs) continue;
      const headers = obs.payload.headers as Record<string, unknown>;
      const encoding = getHeader(headers, 'content-encoding');
      const len = parseInt(getHeader(headers, 'content-length') || '0', 10);
      if (!encoding && len > 2048) {
        out.push(buildFinding(this.metadata, {
          description: `HTML response (${len} bytes) for ${page.url} has no Content-Encoding (gzip/br).`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.RESPONSE_HEADERS,
            excerpt: `content-length=${len}, content-encoding=missing`,
            data: { contentLength: len, contentEncoding: null },
          },
          page,
          fingerprintKey: 'site:no-compression',
        }));
      }
    }
    return out;
  },
};

export const performanceRules: Rule[] = [
  oversizedImageRule,
  slowResponseRule,
  renderBlockingScriptsRule,
  heavyPageRule,
  missingCompressionRule,
];
