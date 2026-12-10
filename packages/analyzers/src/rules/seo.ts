import {
  Category,
  ObservationType,
  PageStatus,
  Severity,
  type Rule,
  type RuleContext,
  type RuleFindingInput,
} from '@siteiq/shared';
import { buildFinding, getHeader, getPageObservation, getSiteObservation } from '../helpers.js';

const GENERIC_ANCHORS = new Set([
  'click here',
  'here',
  'read more',
  'learn more',
  'more',
  'link',
  'this link',
  'details',
]);

// ─── 1. Missing Title ────────────────────────────────────
export const missingTitleRule: Rule = {
  metadata: {
    id: 'seo.title.missing',
    name: 'Missing or empty page title',
    category: Category.SEO,
    defaultSeverity: Severity.HIGH,
    rationale: 'The <title> element is one of the strongest on-page SEO signals and defines the clickable headline in search results.',
    remediation: 'Add a unique, descriptive <title> tag (10–60 characters) inside <head> on every page.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/title',
    codeExample: '<head>\n  <title>Product Pricing — SiteIQ</title>\n</head>',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      if (!obs) continue;
      const title = obs.payload.title as string | null;
      if (!title || !title.trim()) {
        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} is missing a <title> tag.`,
          evidence: { observationId: obs.id, type: ObservationType.META, excerpt: '<title> is missing or empty', data: { title: null } },
          page,
          fingerprintKey: 'site:missing-title',
        }));
      }
    }
    return out;
  },
};

// ─── 2. Title Length ─────────────────────────────────────
export const titleLengthRule: Rule = {
  metadata: {
    id: 'seo.title.length',
    name: 'Page title length outside 10–60 characters',
    category: Category.SEO,
    defaultSeverity: Severity.LOW,
    rationale: 'Titles under 10 characters lack context; titles over 60 characters are truncated in search engine result pages.',
    remediation: 'Keep page titles concise and descriptive between 10 and 60 characters.',
    docsUrl: 'https://developers.google.com/search/docs/appearance/title-link',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      const title = (obs?.payload.title as string | null)?.trim();
      if (!obs || !title) continue;
      if (title.length < 10 || title.length > 60) {
        out.push(buildFinding(this.metadata, {
          description: `Title "${title.slice(0, 60)}" is ${title.length} characters (recommended: 10–60).`,
          evidence: { observationId: obs.id, type: ObservationType.META, excerpt: title, data: { title, length: title.length } },
          page,
          fingerprintKey: `title-length:${title.length < 10 ? 'short' : 'long'}`,
        }));
      }
    }
    return out;
  },
};

// ─── 3. Duplicate Titles ─────────────────────────────────
export const duplicateTitleRule: Rule = {
  metadata: {
    id: 'seo.title.duplicate',
    name: 'Duplicate page titles across multiple URLs',
    category: Category.SEO,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Duplicate titles make it harder for search engines to distinguish pages and reduce click-through rates.',
    remediation: 'Give each indexable page a distinct <title> describing its specific content.',
    docsUrl: 'https://developers.google.com/search/docs/appearance/title-link',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const byTitle = new Map<string, Array<{ page: typeof ctx.pages[0]; obsId: string; title: string }>>();
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      const title = (obs?.payload.title as string | null)?.trim();
      if (!obs || !title) continue;
      const key = title.toLowerCase();
      const arr = byTitle.get(key) ?? [];
      arr.push({ page, obsId: obs.id, title });
      byTitle.set(key, arr);
    }

    const out: RuleFindingInput[] = [];
    for (const [key, entries] of byTitle) {
      if (entries.length < 2) continue;
      for (const entry of entries) {
        out.push(buildFinding(this.metadata, {
          description: `${entries.length} pages share the title "${entry.title}".`,
          evidence: { observationId: entry.obsId, type: ObservationType.META, excerpt: entry.title, data: { title: entry.title, duplicateCount: entries.length } },
          page: entry.page,
          fingerprintKey: `dup-title:${key}`,
        }));
      }
    }
    return out;
  },
};

// ─── 4. Missing Meta Description ─────────────────────────
export const missingMetaDescriptionRule: Rule = {
  metadata: {
    id: 'seo.meta-description.missing',
    name: 'Missing meta description',
    category: Category.SEO,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Meta descriptions often serve as the snippet in search results and strongly influence organic click-through rate.',
    remediation: 'Add a unique <meta name="description" content="..."> tag (70–160 characters) inside <head>.',
    docsUrl: 'https://developers.google.com/search/docs/appearance/snippet',
    codeExample: '<meta name="description" content="Scan websites for SEO, security, performance, and accessibility issues." />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      if (!obs) continue;
      const description = obs.payload.description as string | null;
      if (!description || !description.trim()) {
        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} has no meta description.`,
          evidence: { observationId: obs.id, type: ObservationType.META, excerpt: '<meta name="description"> is missing', data: { description: null } },
          page,
          fingerprintKey: 'site:missing-meta-description',
        }));
      }
    }
    return out;
  },
};

// ─── 5. Meta Description Length ──────────────────────────
export const metaDescriptionLengthRule: Rule = {
  metadata: {
    id: 'seo.meta-description.length',
    name: 'Meta description length outside 50–160 characters',
    category: Category.SEO,
    defaultSeverity: Severity.LOW,
    rationale: 'Descriptions that are too short under-inform users; overly long ones get truncated in SERPs.',
    remediation: 'Aim for 70–160 characters summarizing the page clearly.',
    docsUrl: 'https://developers.google.com/search/docs/appearance/snippet',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      const desc = (obs?.payload.description as string | null)?.trim();
      if (!obs || !desc) continue;
      if (desc.length < 50 || desc.length > 160) {
        out.push(buildFinding(this.metadata, {
          description: `Meta description is ${desc.length} characters (recommended: 50–160).`,
          evidence: { observationId: obs.id, type: ObservationType.META, excerpt: desc.slice(0, 160), data: { length: desc.length } },
          page,
          fingerprintKey: `meta-desc-length:${desc.length < 50 ? 'short' : 'long'}`,
        }));
      }
    }
    return out;
  },
};

// ─── 6. Missing / Multiple H1 & Heading Skips ────────────
export const headingHierarchyRule: Rule = {
  metadata: {
    id: 'seo.headings.structure',
    name: 'Heading hierarchy issues (missing H1, multiple H1s, or skipped levels)',
    category: Category.SEO,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Clear heading structure (one H1 and sequential H2–H6 levels) helps both search engines and screen-reader users navigate content.',
    remediation: 'Include one descriptive <h1> per page and avoid skipping heading levels (e.g. jumping from <h1> to <h3>).',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/Heading_Elements',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.HEADINGS);
      if (!obs) continue;
      const headings = (obs.payload.headings as Array<{ level: number; text: string }>) ?? [];
      const h1s = headings.filter((h) => h.level === 1);

      if (h1s.length === 0) {
        out.push(buildFinding(this.metadata, {
          title: 'Missing H1 heading',
          description: `Page ${page.url} has no <h1> heading.`,
          evidence: { observationId: obs.id, type: ObservationType.HEADINGS, excerpt: '0 <h1> elements found', data: { h1Count: 0 } },
          page,
          fingerprintKey: 'headings:missing-h1',
        }));
      } else if (h1s.length > 1) {
        out.push(buildFinding(this.metadata, {
          severity: Severity.LOW,
          title: 'Multiple H1 headings',
          description: `Page ${page.url} has ${h1s.length} <h1> headings.`,
          evidence: { observationId: obs.id, type: ObservationType.HEADINGS, excerpt: h1s.map((h) => h.text).join(' | ').slice(0, 200), data: { h1Count: h1s.length } },
          page,
          fingerprintKey: 'headings:multiple-h1',
        }));
      }

      for (let i = 1; i < headings.length; i++) {
        const prev = headings[i - 1];
        const curr = headings[i];
        if (curr.level - prev.level > 1) {
          out.push(buildFinding(this.metadata, {
            severity: Severity.LOW,
            title: 'Skipped heading level',
            description: `Heading jumps from <h${prev.level}> to <h${curr.level}> ("${curr.text.slice(0, 60)}").`,
            evidence: { observationId: obs.id, type: ObservationType.HEADINGS, excerpt: `h${prev.level} -> h${curr.level}`, data: { from: prev.level, to: curr.level, text: curr.text } },
            page,
            fingerprintKey: `headings:skip:${prev.level}-${curr.level}`,
          }));
          break;
        }
      }
    }
    return out;
  },
};

// ─── 7. Missing Canonical ────────────────────────────────
export const missingCanonicalRule: Rule = {
  metadata: {
    id: 'seo.canonical.missing',
    name: 'Missing canonical link tag',
    category: Category.SEO,
    defaultSeverity: Severity.LOW,
    rationale: 'Without <link rel="canonical">, URL variations (query parameters, trailing slashes) can dilute ranking signals.',
    remediation: 'Add a self-referencing <link rel="canonical" href="..."> in <head>.',
    docsUrl: 'https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls',
    codeExample: '<link rel="canonical" href="https://example.com/page" />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      if (!obs) continue;
      if (!obs.payload.canonical) {
        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} does not specify a canonical URL.`,
          evidence: { observationId: obs.id, type: ObservationType.META, excerpt: '<link rel="canonical"> not found', data: { canonical: null } },
          page,
          fingerprintKey: 'site:missing-canonical',
        }));
      }
    }
    return out;
  },
};

// ─── 8. Missing lang / viewport / charset ────────────────
export const htmlMetaEssentialsRule: Rule = {
  metadata: {
    id: 'seo.meta.essentials',
    name: 'Missing HTML lang or viewport meta tag',
    category: Category.SEO,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Missing <html lang> affects international SEO and screen readers; missing viewport breaks mobile-friendliness.',
    remediation: 'Set lang="en" (or appropriate BCP 47 code) on <html> and add <meta name="viewport" content="width=device-width, initial-scale=1">.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Viewport_meta_tag',
    codeExample: '<html lang="en">\n  <meta name="viewport" content="width=device-width, initial-scale=1" />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      if (!obs) continue;
      if (!obs.payload.lang) {
        out.push(buildFinding(this.metadata, {
          title: 'Missing HTML lang attribute',
          description: `Page ${page.url} has no lang attribute on <html>.`,
          evidence: { observationId: obs.id, type: ObservationType.META, excerpt: '<html lang> is empty', data: { lang: null } },
          page,
          fingerprintKey: 'site:missing-lang',
        }));
      }
      if (!obs.payload.viewport) {
        out.push(buildFinding(this.metadata, {
          title: 'Missing viewport meta tag',
          description: `Page ${page.url} is missing <meta name="viewport">.`,
          evidence: { observationId: obs.id, type: ObservationType.META, excerpt: '<meta name="viewport"> missing', data: { viewport: null } },
          page,
          fingerprintKey: 'site:missing-viewport',
        }));
      }
    }
    return out;
  },
};

// ─── 9. noindex Detection ────────────────────────────────
export const noindexRule: Rule = {
  metadata: {
    id: 'seo.meta.noindex',
    name: 'Page blocked from indexing (noindex)',
    category: Category.SEO,
    defaultSeverity: Severity.HIGH,
    rationale: 'A robots meta tag or X-Robots-Tag header containing "noindex" prevents search engines from indexing the page.',
    remediation: 'Remove "noindex" if this page should appear in search results.',
    docsUrl: 'https://developers.google.com/search/docs/crawling-indexing/block-indexing',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const metaObs = getPageObservation(page, ObservationType.META);
      const hdrObs = getPageObservation(page, ObservationType.RESPONSE_HEADERS);
      const metaRobots = String(metaObs?.payload.robots ?? '').toLowerCase();
      const xRobots = (getHeader(hdrObs?.payload.headers as Record<string, unknown>, 'x-robots-tag') ?? '').toLowerCase();

      if (metaRobots.includes('noindex') || xRobots.includes('noindex')) {
        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} has a noindex directive (${metaRobots || xRobots}).`,
          evidence: {
            observationId: metaObs?.id ?? hdrObs?.id,
            type: ObservationType.META,
            excerpt: `robots=${metaRobots || xRobots}`,
            data: { metaRobots, xRobots },
          },
          page,
          fingerprintKey: `noindex:${page.url}`,
        }));
      }
    }
    return out;
  },
};

// ─── 10. Open Graph / Social Tags ────────────────────────
export const missingSocialTagsRule: Rule = {
  metadata: {
    id: 'seo.social.og-missing',
    name: 'Missing Open Graph social tags',
    category: Category.SEO,
    defaultSeverity: Severity.INFO,
    rationale: 'Open Graph tags (og:title, og:description, og:image) control link previews on social and messaging platforms.',
    remediation: 'Add og:title, og:description, and og:image meta tags to improve link sharing.',
    docsUrl: 'https://ogp.me/',
    codeExample: '<meta property="og:title" content="Page Title" />\n<meta property="og:description" content="Summary" />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      if (!obs) continue;
      if (!obs.payload.ogTitle || !obs.payload.ogDescription) {
        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} is missing Open Graph title/description metadata.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.META,
            excerpt: `og:title=${obs.payload.ogTitle ?? 'null'}, og:description=${obs.payload.ogDescription ?? 'null'}`,
            data: { ogTitle: obs.payload.ogTitle ?? null, ogDescription: obs.payload.ogDescription ?? null },
          },
          page,
          fingerprintKey: 'site:missing-og',
        }));
      }
    }
    return out;
  },
};

// ─── 11. Broken Internal Links (4xx / 5xx) ───────────────
export const brokenLinkRule: Rule = {
  metadata: {
    id: 'seo.link.broken',
    name: 'Broken internal link (4xx/5xx)',
    category: Category.SEO,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Broken links frustrate users, waste crawl budget, and break link equity flow across your site.',
    remediation: 'Update or remove links pointing to URLs returning 4xx/5xx status codes, or restore the destination route.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/404',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.statusCode && page.statusCode >= 400) {
        out.push(buildFinding(this.metadata, {
          severity: page.statusCode >= 500 ? Severity.HIGH : Severity.MEDIUM,
          description: `URL ${page.url} returned HTTP ${page.statusCode}${page.discoveredFrom ? ` (linked from ${page.discoveredFrom})` : ''}.`,
          evidence: {
            type: 'page',
            excerpt: `HTTP ${page.statusCode} at ${page.url}`,
            data: { url: page.url, statusCode: page.statusCode, discoveredFrom: page.discoveredFrom ?? null },
          },
          page,
          fingerprintKey: `broken-link:${page.url}:${page.statusCode}`,
        }));
      }
    }
    return out;
  },
};

// ─── 12. Generic / Empty Anchor Text ─────────────────────
export const genericAnchorTextRule: Rule = {
  metadata: {
    id: 'seo.link.generic-anchor',
    name: 'Links with empty or generic anchor text',
    category: Category.SEO,
    defaultSeverity: Severity.LOW,
    rationale: 'Descriptive link text helps search engines understand destination pages and gives screen-reader users clear context.',
    remediation: 'Replace generic text like "click here" or "read more" with descriptive phrases.',
    docsUrl: 'https://developers.google.com/search/docs/crawling-indexing/links-crawlable',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.LINKS);
      if (!obs) continue;
      const links = (obs.payload.links as Array<{ href: string; text: string }>) ?? [];
      const bad = links.filter((l) => {
        const t = (l.text || '').trim().toLowerCase();
        return t.length === 0 || GENERIC_ANCHORS.has(t);
      });
      if (bad.length > 0) {
        out.push(buildFinding(this.metadata, {
          description: `${bad.length} link(s) on ${page.url} use empty or generic anchor text (e.g. "${bad[0].text || '(empty)'}").`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.LINKS,
            excerpt: bad.slice(0, 3).map((b) => `"${b.text}" -> ${b.href}`).join('; '),
            data: { count: bad.length, samples: bad.slice(0, 5) },
          },
          page,
          fingerprintKey: 'site:generic-anchor-text',
        }));
      }
    }
    return out;
  },
};

// ─── 13. Site-level robots.txt & sitemap.xml Presence ────
export const siteDiscoveryFilesRule: Rule = {
  metadata: {
    id: 'seo.sitemap.missing',
    name: 'Missing XML sitemap',
    category: Category.SEO,
    defaultSeverity: Severity.INFO,
    rationale: 'An XML sitemap helps search engines discover and prioritize important URLs across your site.',
    remediation: 'Publish a valid /sitemap.xml and reference it in /robots.txt via a Sitemap: directive.',
    docsUrl: 'https://developers.google.com/search/docs/crawling-indexing/sitemaps/overview',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    const smObs = getSiteObservation(ctx, ObservationType.SITEMAP);
    if (smObs && smObs.payload.found === false) {
      out.push(buildFinding(this.metadata, {
        description: `No XML sitemap was found at ${ctx.targetUrl} (checked robots.txt directives and /sitemap.xml).`,
        evidence: {
          observationId: smObs.id,
          type: ObservationType.SITEMAP,
          excerpt: 'sitemap.xml not found',
          data: { sitemapsChecked: smObs.payload.sitemapsChecked },
        },
        fingerprintKey: 'site:missing-sitemap',
      }));
    }
    return out;
  },
};

export const seoRules: Rule[] = [
  missingTitleRule,
  titleLengthRule,
  duplicateTitleRule,
  missingMetaDescriptionRule,
  metaDescriptionLengthRule,
  headingHierarchyRule,
  missingCanonicalRule,
  htmlMetaEssentialsRule,
  noindexRule,
  missingSocialTagsRule,
  brokenLinkRule,
  genericAnchorTextRule,
  siteDiscoveryFilesRule,
];
