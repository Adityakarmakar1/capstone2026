import { describe, it, expect } from 'vitest';
import {
  Category,
  FindingStatus,
  ObservationType,
  PageStatus,
  Severity,
  type PageContext,
  type RuleContext,
} from '@siteiq/shared';
import { createDefaultRegistry, computeScores, aggregateFindings } from '../index.js';

function makePage(overrides: Partial<PageContext> = {}): PageContext {
  return {
    id: overrides.id ?? 'page-1',
    url: overrides.url ?? 'https://example.com/',
    statusCode: overrides.statusCode ?? 200,
    status: overrides.status ?? PageStatus.OK,
    depth: overrides.depth ?? 0,
    loadMs: overrides.loadMs ?? 250,
    observations: overrides.observations ?? [],
    ...overrides,
  };
}

function makeCtx(pages: PageContext[], siteObservations: RuleContext['siteObservations'] = []): RuleContext {
  return {
    scanId: 'scan-1',
    projectId: 'proj-1',
    targetUrl: 'https://example.com',
    pages,
    siteObservations,
  };
}

describe('Analyzer Rule Packs & Scoring', () => {
  const reg = createDefaultRegistry();

  it('registers 25+ rules across SEO, Security, Performance, Accessibility, and UX', () => {
    const all = reg.getAllRules();
    expect(all.length).toBeGreaterThanOrEqual(25);
    expect(reg.getRulesByCategory(Category.SEO).length).toBeGreaterThanOrEqual(10);
    expect(reg.getRulesByCategory(Category.SECURITY).length).toBeGreaterThanOrEqual(6);
    expect(reg.getRulesByCategory(Category.PERFORMANCE).length).toBeGreaterThanOrEqual(5);
    expect(reg.getRulesByCategory(Category.ACCESSIBILITY).length).toBeGreaterThanOrEqual(4);
  });

  it('passes cleanly on a well-configured page', async () => {
    const page = makePage({
      observations: [
        {
          id: 'obs-meta',
          type: ObservationType.META,
          schemaVersion: 1,
          payload: {
            title: 'SiteIQ — Modern Website Auditing Platform',
            description: 'Scan websites for SEO, security, performance, and accessibility issues with zero re-crawl analysis.',
            canonical: 'https://example.com/',
            viewport: 'width=device-width, initial-scale=1',
            lang: 'en',
            ogTitle: 'SiteIQ',
            ogDescription: 'Modern Website Auditing Platform',
            robots: 'index, follow',
          },
        },
        {
          id: 'obs-h',
          type: ObservationType.HEADINGS,
          schemaVersion: 1,
          payload: { headings: [{ level: 1, text: 'SiteIQ' }, { level: 2, text: 'Features' }] },
        },
        {
          id: 'obs-hdr',
          type: ObservationType.RESPONSE_HEADERS,
          schemaVersion: 1,
          payload: {
            headers: {
              'content-security-policy': "default-src 'self'",
              'strict-transport-security': 'max-age=31536000; includeSubDomains',
              'x-frame-options': 'DENY',
              'x-content-type-options': 'nosniff',
              'referrer-policy': 'strict-origin-when-cross-origin',
            },
          },
        },
        {
          id: 'obs-img',
          type: ObservationType.IMAGES,
          schemaVersion: 1,
          payload: {
            images: [
              { src: 'https://example.com/hero.webp', alt: 'Dashboard preview', naturalWidth: 400, naturalHeight: 300, renderedWidth: 400, renderedHeight: 300 },
            ],
          },
        },
        {
          id: 'obs-forms',
          type: ObservationType.FORMS,
          schemaVersion: 1,
          payload: {
            forms: [{ action: 'https://example.com/login', method: 'POST', inputs: [{ type: 'email', name: 'email', id: 'email', hasLabel: true }] }],
          },
        },
        {
          id: 'obs-cookies',
          type: ObservationType.COOKIES,
          schemaVersion: 1,
          payload: {
            cookies: [{ name: 'sid', domain: 'example.com', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }],
          },
        },
      ],
    });

    const out = await reg.evaluateContext(makeCtx([page], [
      { id: 'obs-sm', type: ObservationType.SITEMAP, schemaVersion: 1, payload: { found: true, urls: ['https://example.com/'] } },
    ]));

    expect(out.findings).toHaveLength(0);
    expect(out.scores.overall).toBe(100);
  });

  it('flags SEO issues: missing title, missing meta description, duplicate titles, broken links, generic anchor', async () => {
    const p1 = makePage({
      id: 'p1',
      url: 'https://example.com/',
      observations: [
        { id: 'm1', type: ObservationType.META, schemaVersion: 1, payload: { title: 'Same Title', description: null, lang: 'en', viewport: 'width=device-width' } },
        { id: 'l1', type: ObservationType.LINKS, schemaVersion: 1, payload: { links: [{ href: 'https://example.com/about', text: 'click here' }] } },
      ],
    });
    const p2 = makePage({
      id: 'p2',
      url: 'https://example.com/about',
      observations: [
        { id: 'm2', type: ObservationType.META, schemaVersion: 1, payload: { title: 'Same Title', description: 'Valid long description that exceeds fifty characters easily.', lang: 'en', viewport: 'width=device-width' } },
      ],
    });
    const p3 = makePage({
      id: 'p3',
      url: 'https://example.com/broken',
      status: PageStatus.ERROR,
      statusCode: 404,
      discoveredFrom: 'https://example.com/',
      observations: [],
    });

    const out = await reg.evaluateContext(makeCtx([p1, p2, p3]));
    const ruleIds = new Set(out.findings.map((f) => f.ruleId));

    expect(ruleIds.has('seo.meta-description.missing')).toBe(true);
    expect(ruleIds.has('seo.title.duplicate')).toBe(true);
    expect(ruleIds.has('seo.link.broken')).toBe(true);
    expect(ruleIds.has('seo.link.generic-anchor')).toBe(true);
  });

  it('flags Security & Performance & Accessibility & UX issues', async () => {
    const p1 = makePage({
      id: 'p1',
      url: 'https://example.com/',
      loadMs: 3200,
      observations: [
        { id: 'm1', type: ObservationType.META, schemaVersion: 1, payload: { title: 'Test Page Title', description: 'Description over fifty characters long for testing purposes.', viewport: 'width=device-width, user-scalable=no', lang: 'en' } },
        { id: 'h1', type: ObservationType.RESPONSE_HEADERS, schemaVersion: 1, payload: { headers: { 'x-powered-by': 'Express' } } },
        { id: 'c1', type: ObservationType.COOKIES, schemaVersion: 1, payload: { cookies: [{ name: 'auth', domain: 'example.com', secure: false, httpOnly: false }] } },
        { id: 'i1', type: ObservationType.IMAGES, schemaVersion: 1, payload: { images: [{ src: 'http://cdn.other.com/pic.jpg', alt: null, naturalWidth: 2000, naturalHeight: 2000, renderedWidth: 100, renderedHeight: 100 }] } },
        { id: 'f1', type: ObservationType.FORMS, schemaVersion: 1, payload: { forms: [{ action: 'http://example.com/login', method: 'POST', inputs: [{ type: 'password', name: 'pw', id: null, hasLabel: false }] }] } },
        { id: 'a1', type: ObservationType.ACCESSIBILITY, schemaVersion: 1, payload: { violations: [{ id: 'color-contrast', impact: 'serious', description: 'Low contrast', help: 'Ensure contrast >= 4.5:1', helpUrl: 'https://dequeuniversity.com', tags: ['wcag2aa'], nodes: [{ html: '<p>hi</p>', target: ['p'], failureSummary: 'Fix contrast' }] }] } },
        { id: 'con1', type: ObservationType.CONSOLE, schemaVersion: 1, payload: { errors: [{ text: 'TypeError: boom' }], warnings: [], pageErrors: [], failedRequests: [] } },
      ],
    });

    const out = await reg.evaluateContext(makeCtx([p1]));
    const ruleIds = new Set(out.findings.map((f) => f.ruleId));

    expect(ruleIds.has('sec.csp.missing')).toBe(true);
    expect(ruleIds.has('sec.cookie.insecure')).toBe(true);
    expect(ruleIds.has('sec.cookie.no-httponly')).toBe(true);
    expect(ruleIds.has('sec.mixed-content')).toBe(true);
    expect(ruleIds.has('perf.image.oversized')).toBe(true);
    expect(ruleIds.has('perf.response.slow')).toBe(true);
    expect(ruleIds.has('a11y.image-alt.missing')).toBe(true);
    expect(ruleIds.has('a11y.form-label.missing')).toBe(true);
    expect(ruleIds.has('a11y.viewport.zoom-disabled')).toBe(true);
    expect(ruleIds.has('a11y.axe.color-contrast')).toBe(true);
    expect(ruleIds.has('ux.console.errors')).toBe(true);
    expect(out.scores.overall).toBeLessThan(80);
  });

  it('aggregates identical fingerprints across multiple pages into affectedPages[]', () => {
    const raw = Array.from({ length: 10 }, (_, idx) => ({
      ruleId: 'sec.csp.missing',
      category: Category.SECURITY,
      severity: Severity.MEDIUM,
      confidence: 0.95,
      title: 'Missing Content-Security-Policy header',
      description: 'Missing CSP',
      evidence: { excerpt: 'Missing header' },
      fix: { summary: 'Add CSP' },
      pageId: `p-${idx}`,
      pageUrl: `https://example.com/page-${idx}`,
      fingerprint: 'fp-missing-csp',
    }));

    const aggregated = aggregateFindings(raw, 'scan-1', 'proj-1', '0.2.0');
    expect(aggregated).toHaveLength(1);
    expect(aggregated[0].affectedCount).toBe(10);
    expect(aggregated[0].affectedPages).toHaveLength(10);
  });

  it('excludes ignored and fixed findings from score penalties', () => {
    const scoresOpen = computeScores([
      { category: Category.SECURITY, severity: Severity.CRITICAL, status: FindingStatus.OPEN, affectedCount: 1 },
    ], 1);
    const scoresIgnored = computeScores([
      { category: Category.SECURITY, severity: Severity.CRITICAL, status: FindingStatus.IGNORED, affectedCount: 1 },
    ], 1);

    expect(scoresOpen.byCategory.security).toBe(75);
    expect(scoresIgnored.byCategory.security).toBe(100);
    expect(scoresIgnored.overall).toBe(100);
  });
});
