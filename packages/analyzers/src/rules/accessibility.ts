import {
  Category,
  ConfidenceClass,
  ObservationType,
  PageStatus,
  Severity,
  type Rule,
  type RuleContext,
  type RuleFindingInput,
} from '@siteiq/shared';
import { buildFinding, getPageObservation } from '../helpers.js';

function mapAxeImpact(impact: string | undefined): Severity {
  switch (impact) {
    case 'critical': return Severity.CRITICAL;
    case 'serious': return Severity.HIGH;
    case 'moderate': return Severity.MEDIUM;
    case 'minor': return Severity.LOW;
    default: return Severity.MEDIUM;
  }
}

// ─── 1. Missing Image Alt Text ───────────────────────────
export const missingImageAltRule: Rule = {
  metadata: {
    id: 'a11y.image-alt.missing',
    name: 'Images missing alt attribute',
    category: Category.ACCESSIBILITY,
    defaultSeverity: Severity.HIGH,
    rationale: 'Screen readers rely on the alt attribute to describe meaningful images; decorative images should explicitly set alt="".',
    remediation: 'Add descriptive alt="..." text for informative images, or alt="" for purely decorative images.',
    docsUrl: 'https://www.w3.org/WAI/tutorials/images/',
    codeExample: '<img src="chart.png" alt="Quarterly revenue grew 24% in Q4" />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.IMAGES);
      if (!obs) continue;
      const images = (obs.payload.images as Array<{ src: string; alt: string | null }>) ?? [];
      const missing = images.filter((img) => img.alt === null);

      if (missing.length > 0) {
        out.push(buildFinding(this.metadata, {
          description: `${missing.length} image(s) on ${page.url} have no alt attribute.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.IMAGES,
            excerpt: `<img src="${missing[0].src}"> missing alt attribute`,
            data: { count: missing.length, images: missing.slice(0, 5) },
          },
          page,
          fingerprintKey: 'site:missing-image-alt',
        }));
      }
    }
    return out;
  },
};

// ─── 2. Unlabeled Form Inputs ────────────────────────────
export const missingFormLabelRule: Rule = {
  metadata: {
    id: 'a11y.form-label.missing',
    name: 'Form inputs without accessible labels',
    category: Category.ACCESSIBILITY,
    defaultSeverity: Severity.HIGH,
    rationale: 'Placeholder text is not a substitute for a <label>; assistive technologies require <label for="...">, wrapping <label>, or aria-label.',
    remediation: 'Associate every form input with a <label for="id"> or provide aria-label / aria-labelledby.',
    docsUrl: 'https://www.w3.org/WAI/tutorials/forms/labels/',
    codeExample: '<label for="username">Username</label>\n<input id="username" type="text" name="username" />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.FORMS);
      if (!obs) continue;
      const forms = (obs.payload.forms as Array<{
        inputs: Array<{ type: string; name: string | null; id: string | null; hasLabel: boolean }>;
      }>) ?? [];

      const nonLabelTypes = new Set(['hidden', 'submit', 'reset', 'button', 'image']);
      const unlabeled: Array<{ type: string; name: string | null; id: string | null; hasLabel: boolean }> = [];

      for (const form of forms) {
        for (const input of form.inputs ?? []) {
          if (nonLabelTypes.has(input.type)) continue;
          if (!input.hasLabel) unlabeled.push(input);
        }
      }

      if (unlabeled.length > 0) {
        out.push(buildFinding(this.metadata, {
          description: `${unlabeled.length} form input(s) on ${page.url} have no associated label.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.FORMS,
            excerpt: unlabeled.slice(0, 3).map((u) => `<input type="${u.type}" name="${u.name ?? ''}">`).join(', '),
            data: { count: unlabeled.length, inputs: unlabeled.slice(0, 5) },
          },
          page,
          fingerprintKey: 'site:missing-form-label',
        }));
      }
    }
    return out;
  },
};

// ─── 3. Viewport Zoom Disabled ───────────────────────────
export const zoomDisabledRule: Rule = {
  metadata: {
    id: 'a11y.viewport.zoom-disabled',
    name: 'Pinch-to-zoom disabled in viewport meta tag',
    category: Category.ACCESSIBILITY,
    defaultSeverity: Severity.HIGH,
    rationale: 'Setting user-scalable=no or maximum-scale=1 prevents low-vision users from zooming page content.',
    remediation: 'Remove user-scalable=no and ensure maximum-scale is >= 2 (or omitted).',
    docsUrl: 'https://dequeuniversity.com/rules/axe/4.9/meta-viewport',
    codeExample: '<meta name="viewport" content="width=device-width, initial-scale=1" />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.META);
      const vp = String(obs?.payload.viewport ?? '').toLowerCase();
      if (!obs || !vp) continue;
      if (/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(\.0+)?\b/.test(vp)) {
        out.push(buildFinding(this.metadata, {
          description: `Viewport meta on ${page.url} restricts user zooming ("${vp}").`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.META,
            excerpt: vp,
            data: { viewport: vp },
          },
          page,
          fingerprintKey: 'site:zoom-disabled',
        }));
      }
    }
    return out;
  },
};

// ─── 4. axe-core WCAG Violations ─────────────────────────
export const axeCoreRule: Rule = {
  metadata: {
    id: 'a11y.axe.wcag',
    name: 'WCAG accessibility violations (axe-core)',
    category: Category.ACCESSIBILITY,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Automated WCAG 2.1 checks via axe-core detect contrast, ARIA, landmark, keyboard, and semantic violations.',
    remediation: 'Inspect the failing element selectors and follow the linked Deque University guidance.',
    docsUrl: 'https://dequeuniversity.com/rules/axe/',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    // Rules already covered by dedicated high-signal rules above to avoid duplicates
    const DEDUP_AXE_IDS = new Set(['image-alt', 'label', 'meta-viewport']);

    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.ACCESSIBILITY);
      if (!obs) continue;
      const violations = (obs.payload.violations as Array<{
        id: string;
        impact: string;
        description: string;
        help: string;
        helpUrl: string;
        tags: string[];
        nodes: Array<{ html: string; target: string[]; failureSummary?: string }>;
      }>) ?? [];

      for (const v of violations) {
        if (DEDUP_AXE_IDS.has(v.id)) continue;
        const firstNode = v.nodes?.[0];
        const selector = Array.isArray(firstNode?.target) ? firstNode.target.join(' ') : undefined;
        out.push({
          ruleId: `a11y.axe.${v.id}`,
          category: Category.ACCESSIBILITY,
          severity: mapAxeImpact(v.impact),
          confidence: 0.95,
          confidenceClass: ConfidenceClass.CONFIRMED_OBSERVATION,
          title: v.help || v.id,
          description: v.description || `axe-core rule "${v.id}" reported ${v.nodes?.length ?? 1} node violation(s).`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.ACCESSIBILITY,
            excerpt: firstNode?.html || v.help,
            selector,
            data: {
              axeRuleId: v.id,
              impact: v.impact,
              tags: v.tags,
              nodeCount: v.nodes?.length ?? 0,
            },
          },
          fix: {
            summary: firstNode?.failureSummary || v.help,
            docsUrl: v.helpUrl,
          },
          pageId: page.id,
          pageUrl: page.url,
          fingerprint: `axe:${v.id}`,
        });
      }
    }
    return out;
  },
};

// ─── 5. Runtime Console Errors & Failed Network Requests (Item 47) ──
export const runtimeConsoleRule: Rule = {
  metadata: {
    id: 'ux.console.errors',
    name: 'Browser console errors or failed subresource requests',
    category: Category.UX,
    defaultSeverity: Severity.LOW,
    rationale: 'Uncaught JavaScript exceptions, console errors, and failed subresource requests indicate broken interactivity or missing assets.',
    remediation: 'Resolve uncaught JavaScript errors and broken subresource URLs reported during page load.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/API/console/error_static',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.CONSOLE);
      if (!obs) continue;
      const errors = (obs.payload.errors as Array<{ text: string }>) ?? [];
      const pageErrors = (obs.payload.pageErrors as Array<{ message: string }>) ?? [];
      const failedRequests = (obs.payload.failedRequests as Array<{ url: string; errorText: string }>) ?? [];

      const totalRuntimeIssues = errors.length + pageErrors.length;
      if (totalRuntimeIssues > 0) {
        out.push(buildFinding(this.metadata, {
          severity: pageErrors.length > 0 ? Severity.MEDIUM : Severity.LOW,
          title: 'JavaScript console or uncaught page errors',
          description: `Page ${page.url} emitted ${errors.length} console error(s) and ${pageErrors.length} uncaught exception(s).`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.CONSOLE,
            excerpt: (pageErrors[0]?.message || errors[0]?.text || '').slice(0, 200),
            data: { errors: errors.slice(0, 5), pageErrors: pageErrors.slice(0, 5) },
          },
          page,
          fingerprintKey: `console-errors:${(pageErrors[0]?.message || errors[0]?.text || '').slice(0, 60)}`,
        }));
      }

      // Exclude SSRF-blocked test/external requests noise only if empty; report real failed requests
      const nonBlockedFailed = failedRequests.filter((r) => !r.errorText.includes('ERR_BLOCKED_BY_CLIENT'));
      if (nonBlockedFailed.length > 0) {
        out.push(buildFinding(this.metadata, {
          title: 'Failed subresource network requests',
          description: `${nonBlockedFailed.length} subresource request(s) failed to load on ${page.url}.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.CONSOLE,
            excerpt: nonBlockedFailed.slice(0, 3).map((r) => `${r.url} (${r.errorText})`).join('; '),
            data: { failedRequests: nonBlockedFailed.slice(0, 5) },
          },
          page,
          fingerprintKey: `failed-req:${nonBlockedFailed[0].url}`,
        }));
      }
    }
    return out;
  },
};

export const accessibilityRules: Rule[] = [
  missingImageAltRule,
  missingFormLabelRule,
  zoomDisabledRule,
  axeCoreRule,
  runtimeConsoleRule,
];
