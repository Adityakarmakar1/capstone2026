import {
  AnalysisStatus,
  FindingStatus,
  SEVERITY_ORDER,
  type AffectedPageRef,
  type Finding as FindingDTO,
  type ObservationRecord,
  type PageContext,
  type Rule,
  type RuleContext,
  type RuleFindingInput,
  type RuleMetadata,
  type ScanScores,
  type Severity,
} from '@siteiq/shared';
import { Finding, Page, PageObservation, Scan } from '@siteiq/db';
import { computeScores } from './scoring.js';
import { seoRules } from './rules/seo.js';
import { securityRules } from './rules/security.js';
import { performanceRules } from './rules/performance.js';
import { accessibilityRules } from './rules/accessibility.js';
import { contentRules } from './rules/content.js';
import { uxRules } from './rules/ux.js';
import { ecommerceRules, scanHasCommerce } from './rules/ecommerce.js';
import { Category } from '@siteiq/shared';

export { computeScores, SEVERITY_WEIGHTS, CORE_CATEGORIES, CONDITIONAL_CATEGORIES } from './scoring.js';
export { compareScans, comparisonRejectionReasons, type ComparisonInput } from './comparison.js';
export { seoRules } from './rules/seo.js';
export { securityRules } from './rules/security.js';
export { performanceRules } from './rules/performance.js';
export { accessibilityRules } from './rules/accessibility.js';
export { contentRules } from './rules/content.js';
export { uxRules } from './rules/ux.js';
export { ecommerceRules, scanHasCommerce } from './rules/ecommerce.js';

export interface AnalysisOutput {
  findings: FindingDTO[];
  scores: ScanScores;
  analyzerVersion: string;
}

export class AnalyzerRegistry {
  private rules: Map<string, Rule> = new Map();

  register(rule: Rule): void {
    const id = rule.metadata.id;
    if (this.rules.has(id)) {
      throw new Error(`Rule ${id} is already registered`);
    }
    this.rules.set(id, rule);
  }

  registerMany(rules: Rule[]): void {
    for (const r of rules) this.register(r);
  }

  unregister(ruleId: string): void {
    this.rules.delete(ruleId);
  }

  getRule(ruleId: string): Rule | undefined {
    return this.rules.get(ruleId);
  }

  getAllRules(): Rule[] {
    return Array.from(this.rules.values());
  }

  getAllRuleMetadata(): RuleMetadata[] {
    return this.getAllRules().map((r) => r.metadata);
  }

  getRulesByCategory(category: string): Rule[] {
    return this.getAllRules().filter((r) => r.metadata.category === category);
  }

  /**
   * Evaluate all registered rules against a RuleContext, aggregate duplicate
   * fingerprints into site-level findings with affectedPages[], and compute scores.
   */
  async evaluateContext(
    ctx: RuleContext,
    analyzerVersion: string = '0.3.0',
    ignoredByFingerprint?: Map<string, { status: FindingStatus; ignoreReason?: string | null }>
  ): Promise<AnalysisOutput> {
    const rawFindings: RuleFindingInput[] = [];

    for (const rule of this.rules.values()) {
      try {
        const results = await rule.evaluate(ctx);
        rawFindings.push(...results);
      } catch (error) {
        console.error(`Rule ${rule.metadata.id} failed:`, error);
      }
    }

    const findings = aggregateFindings(
      rawFindings,
      ctx.scanId,
      ctx.projectId,
      analyzerVersion,
      ignoredByFingerprint
    );

    const scores = computeScores(findings, ctx.pages.length, {
      applicableCategories: scanHasCommerce(ctx) ? [Category.ECOMMERCE] : [],
    });

    return { findings, scores, analyzerVersion };
  }
}

/**
 * Aggregate raw per-page rule emissions by fingerprint into site-level findings
 * with affectedPages[] and counts.
 */
export function aggregateFindings(
  rawFindings: RuleFindingInput[],
  scanId: string,
  projectId: string,
  analyzerVersion: string,
  statusOverrides?: Map<string, { status: FindingStatus; ignoreReason?: string | null }>
): FindingDTO[] {
  const grouped = new Map<string, FindingDTO & { _seenPageIds: Set<string> }>();

  for (const raw of rawFindings) {
    const existing = grouped.get(raw.fingerprint);
    const pageRef: AffectedPageRef | null = raw.pageId && raw.pageUrl
      ? { pageId: raw.pageId, url: raw.pageUrl, evidence: raw.evidence }
      : null;

    if (!existing) {
      const override = statusOverrides?.get(raw.fingerprint);
      const seenPageIds = new Set<string>();
      const affectedPages: AffectedPageRef[] = [];
      if (pageRef) {
        seenPageIds.add(pageRef.pageId);
        affectedPages.push(pageRef);
      }

      grouped.set(raw.fingerprint, {
        scanId,
        projectId,
        ruleId: raw.ruleId,
        category: raw.category,
        severity: raw.severity,
        confidence: raw.confidence,
        confidenceClass: raw.confidenceClass,
        title: raw.title,
        description: raw.description,
        evidence: raw.evidence,
        fix: raw.fix,
        affectedPages,
        affectedCount: affectedPages.length || 1,
        analyzerVersion,
        status: override?.status ?? FindingStatus.OPEN,
        ignoreReason: override?.ignoreReason ?? null,
        fingerprint: raw.fingerprint,
        _seenPageIds: seenPageIds,
      });
    } else if (pageRef && !existing._seenPageIds.has(pageRef.pageId)) {
      existing._seenPageIds.add(pageRef.pageId);
      existing.affectedPages.push(pageRef);
      existing.affectedCount = existing.affectedPages.length;
    }
  }

  return Array.from(grouped.values())
    .map(({ _seenPageIds, ...finding }) => finding)
    .sort((a, b) => {
      const sevDiff = (SEVERITY_ORDER[a.severity as Severity] ?? 9) - (SEVERITY_ORDER[b.severity as Severity] ?? 9);
      if (sevDiff !== 0) return sevDiff;
      return b.affectedCount - a.affectedCount;
    });
}

export function createDefaultRegistry(): AnalyzerRegistry {
  const reg = new AnalyzerRegistry();
  reg.registerMany(seoRules);
  reg.registerMany(securityRules);
  reg.registerMany(performanceRules);
  reg.registerMany(accessibilityRules);
  reg.registerMany(contentRules);
  reg.registerMany(uxRules);
  reg.registerMany(ecommerceRules);
  return reg;
}

export const registry = createDefaultRegistry();

/**
 * Load stored observations for a scan from MongoDB, execute all rules,
 * persist aggregated Findings, and update Scan.scores + analysisStatus.
 * Requires zero re-crawling.
 */
export async function analyzeScan(
  scanId: string,
  analyzerVersion: string = process.env.ANALYZER_VERSION || '0.3.0',
  customRegistry: AnalyzerRegistry = registry
): Promise<AnalysisOutput> {
  const scan = await Scan.findById(scanId);
  if (!scan) {
    throw new Error(`Scan ${scanId} not found`);
  }

  await Scan.findByIdAndUpdate(scanId, {
    analysisStatus: AnalysisStatus.RUNNING,
  });

  try {
    const [pages, siteObsDocs, priorIgnored] = await Promise.all([
      Page.find({ scanId: scan._id }).lean(),
      PageObservation.find({ scanId: scan._id, pageId: null }).lean(),
      Finding.find({ projectId: scan.projectId, status: { $in: [FindingStatus.IGNORED, FindingStatus.FIXED] } })
        .sort({ updatedAt: -1 })
        .lean(),
    ]);

    const pageIds = pages.map((p) => p._id);
    const pageObsDocs = pageIds.length > 0
      ? await PageObservation.find({ pageId: { $in: pageIds } }).lean()
      : [];

    const obsByPageId = new Map<string, ObservationRecord[]>();
    for (const doc of pageObsDocs) {
      if (!doc.pageId) continue;
      const key = doc.pageId.toString();
      const arr = obsByPageId.get(key) ?? [];
      arr.push({
        id: doc._id.toString(),
        pageId: key,
        scanId: doc.scanId?.toString() ?? null,
        type: doc.type,
        payload: (doc.payload as Record<string, unknown>) ?? {},
        schemaVersion: doc.schemaVersion ?? 1,
      });
      obsByPageId.set(key, arr);
    }

    const pageContexts: PageContext[] = pages.map((p) => {
      const pid = p._id.toString();
      return {
        id: pid,
        url: p.url,
        finalUrl: p.finalUrl ?? null,
        statusCode: p.statusCode ?? null,
        status: p.status,
        errorCode: p.errorCode ?? null,
        depth: p.depth,
        discoveredFrom: p.discoveredFrom ?? null,
        loadMs: p.loadMs ?? null,
        observations: obsByPageId.get(pid) ?? [],
      };
    });

    const siteObservations: ObservationRecord[] = siteObsDocs.map((doc) => ({
      id: doc._id.toString(),
      pageId: null,
      scanId: scan._id.toString(),
      type: doc.type,
      payload: (doc.payload as Record<string, unknown>) ?? {},
      schemaVersion: doc.schemaVersion ?? 1,
    }));

    const statusOverrides = new Map<string, { status: FindingStatus; ignoreReason?: string | null }>();
    for (const prev of priorIgnored) {
      if (!statusOverrides.has(prev.fingerprint)) {
        statusOverrides.set(prev.fingerprint, {
          status: prev.status as FindingStatus,
          ignoreReason: prev.ignoreReason ?? null,
        });
      }
    }

    const ctx: RuleContext = {
      scanId: scan._id.toString(),
      projectId: scan.projectId.toString(),
      targetUrl: scan.targetUrl,
      pages: pageContexts,
      siteObservations,
    };

    const output = await customRegistry.evaluateContext(ctx, analyzerVersion, statusOverrides);

    // Replace findings for this scan idempotently
    await Finding.deleteMany({ scanId: scan._id });
    if (output.findings.length > 0) {
      await Finding.insertMany(
        output.findings.map((f) => ({
          ...f,
          scanId: scan._id,
          projectId: scan.projectId,
        })),
        { ordered: false }
      );
    }

    await Scan.findByIdAndUpdate(scanId, {
      analysisStatus: AnalysisStatus.COMPLETED,
      analyzerVersion,
      analyzedAt: new Date(),
      scores: output.scores,
    });

    return output;
  } catch (err) {
    await Scan.findByIdAndUpdate(scanId, {
      analysisStatus: AnalysisStatus.FAILED,
    });
    throw err;
  }
}
