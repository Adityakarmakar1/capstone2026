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

/**
 * Blueprint Phase 2 UX rules beyond console errors (which live with the
 * accessibility pack). These read the `ux` observation captured from the
 * rendered page at the crawler's viewport.
 */

interface UxPayload {
  viewportWidth?: number;
  scrollWidth?: number;
  hasHorizontalOverflow?: boolean;
  interactiveCount?: number;
  smallTapTargetCount?: number;
  smallTapTargetExamples?: string[];
  bodyFontSizePx?: number | null;
}

// ─── 1. Horizontal overflow ──────────────────────────────
export const horizontalOverflowRule: Rule = {
  metadata: {
    id: 'ux.layout.horizontal-overflow',
    name: 'Horizontal page overflow',
    category: Category.UX,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Content wider than the viewport forces sideways scrolling and hides controls off-screen.',
    remediation: 'Find the element exceeding the viewport width and constrain it with max-width: 100%, flexible layouts, or overflow handling.',
    codeExample: 'img, video, table { max-width: 100%; }\n* { box-sizing: border-box; }',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.UX);
      if (!obs) continue;
      const payload = obs.payload as UxPayload;
      if (payload.hasHorizontalOverflow) {
        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} is ${payload.scrollWidth}px wide in a ${payload.viewportWidth}px viewport, causing horizontal scrolling.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.UX,
            excerpt: `scrollWidth ${payload.scrollWidth}px > viewport ${payload.viewportWidth}px`,
            data: { scrollWidth: payload.scrollWidth, viewportWidth: payload.viewportWidth },
          },
          page,
          fingerprintKey: 'site:horizontal-overflow',
        }));
      }
    }
    return out;
  },
};

// ─── 2. Small tap targets ────────────────────────────────
export const smallTapTargetsRule: Rule = {
  metadata: {
    id: 'ux.tap-targets.small',
    name: 'Tap targets below minimum size',
    category: Category.UX,
    defaultSeverity: Severity.LOW,
    rationale: 'Interactive elements smaller than 24x24 CSS px (WCAG 2.5.8 minimum) are hard to tap accurately, especially on touch devices.',
    remediation: 'Increase padding or size of links, buttons and inputs so each target is at least 24x24 CSS px (44x44 is more comfortable).',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.UX);
      if (!obs) continue;
      const payload = obs.payload as UxPayload;
      const count = payload.smallTapTargetCount ?? 0;
      if (count >= 3) {
        out.push(buildFinding(this.metadata, {
          description: `${count} interactive element(s) on ${page.url} are smaller than 24x24 CSS px.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.UX,
            excerpt: (payload.smallTapTargetExamples ?? []).join('; ') || `${count} small tap targets`,
            data: {
              smallTapTargetCount: count,
              interactiveCount: payload.interactiveCount ?? null,
              examples: payload.smallTapTargetExamples ?? [],
            },
          },
          page,
          fingerprintKey: 'site:small-tap-targets',
        }));
      }
    }
    return out;
  },
};

// ─── 3. Tiny body text ───────────────────────────────────
export const tinyTextRule: Rule = {
  metadata: {
    id: 'ux.text.tiny',
    name: 'Very small body text',
    category: Category.UX,
    defaultSeverity: Severity.LOW,
    rationale: 'Body text below 14px is hard to read for many users and often triggers mobile auto-zoom behaviour.',
    remediation: 'Set the base body font size to at least 14px (16px is the common default) and use relative units.',
    codeExample: 'body { font-size: 16px; }',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.UX);
      if (!obs) continue;
      const payload = obs.payload as UxPayload;
      const size = payload.bodyFontSizePx;
      if (typeof size === 'number' && size > 0 && size < 14) {
        out.push(buildFinding(this.metadata, {
          confidence: 0.8,
          confidenceClass: ConfidenceClass.STRONG_EVIDENCE,
          description: `Body text on ${page.url} renders at ${size}px, below the 14px readability floor.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.UX,
            excerpt: `body font-size ${size}px`,
            data: { bodyFontSizePx: size },
          },
          page,
          fingerprintKey: 'site:tiny-body-text',
        }));
      }
    }
    return out;
  },
};

export const uxRules: Rule[] = [
  horizontalOverflowRule,
  smallTapTargetsRule,
  tinyTextRule,
];
