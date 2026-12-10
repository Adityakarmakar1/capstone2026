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
 * Blueprint Phase 2 content rules. These read the `content` observation
 * (visible-text aggregates captured by the crawler) — no page text is stored.
 */

interface ContentPayload {
  wordCount?: number;
  sentenceCount?: number;
  averageSentenceWords?: number;
  longSentenceCount?: number;
  paragraphCount?: number;
  textHash?: string | null;
  sample?: string;
}

// ─── 1. Thin content ─────────────────────────────────────
export const thinContentRule: Rule = {
  metadata: {
    id: 'content.thin',
    name: 'Thin page content',
    category: Category.CONTENT,
    defaultSeverity: Severity.LOW,
    rationale: 'Pages with very little visible text rarely satisfy search intent or explain their purpose to visitors.',
    remediation: 'Expand the page with substantive, original content that answers the visitor\'s intent, or consolidate it with a related page.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.CONTENT);
      if (!obs) continue;
      const payload = obs.payload as ContentPayload;
      const wordCount = payload.wordCount ?? 0;
      if (wordCount < 300) {
        out.push(buildFinding(this.metadata, {
          confidence: 0.7,
          confidenceClass: ConfidenceClass.POTENTIAL,
          description: `Page ${page.url} has only ${wordCount} visible words (below the 300-word thin-content threshold). App, login and checkout screens may legitimately be shorter.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.CONTENT,
            excerpt: `${wordCount} visible words`,
            data: { wordCount, paragraphCount: payload.paragraphCount ?? null },
          },
          page,
          fingerprintKey: `thin-content:${page.url}`,
        }));
      }
    }
    return out;
  },
};

// ─── 2. Duplicate content across pages ───────────────────
export const duplicateContentRule: Rule = {
  metadata: {
    id: 'content.duplicate',
    name: 'Duplicate content across pages',
    category: Category.CONTENT,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Identical visible text on multiple URLs dilutes ranking signals and confuses visitors about which page is canonical.',
    remediation: 'Differentiate the pages, consolidate them, or declare a canonical URL for the duplicate set.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const byHash = new Map<string, Array<{ url: string; obsId: string; wordCount: number }>>();
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.CONTENT);
      if (!obs) continue;
      const payload = obs.payload as ContentPayload;
      if (!payload.textHash || (payload.wordCount ?? 0) < 50) continue;
      const group = byHash.get(payload.textHash) ?? [];
      group.push({ url: page.url, obsId: obs.id, wordCount: payload.wordCount ?? 0 });
      byHash.set(payload.textHash, group);
    }

    const out: RuleFindingInput[] = [];
    for (const [hash, group] of byHash) {
      if (group.length < 2) continue;
      out.push(buildFinding(this.metadata, {
        description: `${group.length} pages share identical visible text (${group[0].wordCount} words): ${group.map((g) => g.url).join(', ')}.`,
        evidence: {
          observationId: group[0].obsId,
          type: ObservationType.CONTENT,
          excerpt: `Identical text hash ${hash} on ${group.length} pages`,
          data: { textHash: hash, urls: group.map((g) => g.url), wordCount: group[0].wordCount },
        },
        fingerprintKey: `duplicate-content:${hash}`,
      }));
    }
    return out;
  },
};

// ─── 3. Hard-to-read sentences ───────────────────────────
export const readabilityRule: Rule = {
  metadata: {
    id: 'content.readability',
    name: 'Long, hard-to-read sentences',
    category: Category.CONTENT,
    defaultSeverity: Severity.LOW,
    rationale: 'Very long average sentences reduce comprehension, especially on mobile and for non-native readers.',
    remediation: 'Break long sentences into shorter ones and use plain language; aim for an average below 25 words per sentence.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.CONTENT);
      if (!obs) continue;
      const payload = obs.payload as ContentPayload;
      const avg = payload.averageSentenceWords ?? 0;
      const longCount = payload.longSentenceCount ?? 0;
      if ((payload.sentenceCount ?? 0) >= 5 && (avg > 25 || longCount >= 5)) {
        out.push(buildFinding(this.metadata, {
          confidence: 0.7,
          confidenceClass: ConfidenceClass.POTENTIAL,
          description: `Page ${page.url} averages ${avg} words per sentence with ${longCount} sentence(s) over 35 words.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.CONTENT,
            excerpt: `Average ${avg} words/sentence, ${longCount} long sentences`,
            data: {
              averageSentenceWords: avg,
              longSentenceCount: longCount,
              sentenceCount: payload.sentenceCount ?? null,
            },
          },
          page,
          fingerprintKey: `readability:${page.url}`,
        }));
      }
    }
    return out;
  },
};

export const contentRules: Rule[] = [
  thinContentRule,
  duplicateContentRule,
  readabilityRule,
];
