import {
  ComparisonVerdict,
  SEVERITY_ORDER,
  type ComparisonFindingInput,
  type ComparisonFindingSnapshot,
  type ComparisonGroupCounts,
  type ComparisonResult,
  type ComparisonScanMeta,
  type ComparisonWarning,
  type PersistingComparisonFinding,
  type Severity,
} from '@siteiq/shared';
import { SEVERITY_WEIGHTS } from './scoring.js';

/**
 * Phase 7 validation / before-after comparison engine (pure, no I/O).
 *
 * Classification is by finding fingerprint — the stable ruleId + normalized
 * context hash (blueprint: "Fingerprint: stable rule ID + normalized
 * context"). Presence means *observed* in that scan, regardless of the
 * manual open/fixed/ignored status: a finding manually marked "fixed" that
 * is still observed in the target scan is persisting, never resolved.
 * Blueprint guardrail: "Do not mark fixed without re-observation."
 *
 * Verdict rule (deterministic, severity-weighted):
 *   improvementWeight = Σ weight(resolved) + Σ (weight(baseline) − weight(target)) over de-escalated
 *   regressionWeight  = Σ weight(new)      + Σ (weight(target) − weight(baseline)) over escalated
 *   weight = SEVERITY_WEIGHTS (critical 25, high 15, medium 7, low 3, info 1 here
 *   so info-level movement still registers).
 *   both 0            → no_change
 *   only improvement  → improved
 *   only regression   → regressed
 *   both > 0          → mixed (even if the net movement is positive; a fix
 *                       that also introduced a regression is not "improved")
 * Persisting findings with unchanged severity do not move the verdict.
 *
 * Comparability: this engine only *warns* (versions, coverage, config,
 * target). Hard rejection (different projects, non-completed scans) is the
 * API layer's job via `comparisonRejectionReasons`. When target coverage
 * shrank, `summary.coverageReduced` is true and `summary.reliable` false:
 * "resolved" may only mean "not crawled this time", so the delta must not
 * be presented as proof of a fix.
 */

export interface ComparisonInput {
  baseline: { scan: ComparisonScanMeta; findings: ComparisonFindingInput[] };
  target: { scan: ComparisonScanMeta; findings: ComparisonFindingInput[] };
}

const CONFIG_FIELDS = [
  'maxPages',
  'queryStringPolicy',
  'maxQueryVariantsPerPath',
  'respectRobotsTxt',
  'externalMetrics',
  'assessmentMode',
  'navigationTimeoutMs',
  'totalTimeoutMs',
] as const;

/**
 * Reasons a comparison must be refused outright (empty = comparable).
 * Blueprint: "Do not compare incomparable scans."
 */
export function comparisonRejectionReasons(
  baseline: ComparisonScanMeta,
  target: ComparisonScanMeta
): string[] {
  const reasons: string[] = [];
  if (baseline.id === target.id) {
    reasons.push('Baseline and target are the same scan.');
  }
  if (baseline.projectId !== target.projectId) {
    reasons.push('Baseline and target scans belong to different projects.');
  }
  for (const [label, scan] of [
    ['Baseline', baseline],
    ['Target', target],
  ] as const) {
    if (scan.status !== 'completed') {
      reasons.push(
        `${label} scan is '${scan.status}', not 'completed'; only completed scans can be compared.`
      );
    } else if (scan.analysisStatus !== 'completed') {
      reasons.push(
        `${label} scan analysis is '${scan.analysisStatus ?? 'not run'}', not 'completed'; findings are not final.`
      );
    }
  }
  return reasons;
}

function weight(severity: string): number {
  return Math.max(SEVERITY_WEIGHTS[severity as Severity] ?? 0, 1);
}

function snapshot(f: ComparisonFindingInput): ComparisonFindingSnapshot {
  return {
    fingerprint: f.fingerprint,
    ruleId: f.ruleId,
    category: f.category,
    severity: f.severity,
    title: f.title,
    status: f.status ?? null,
    affectedCount: f.affectedCount ?? f.affectedPages?.length ?? 1,
    affectedPages: (f.affectedPages ?? []).map((p) => ({ url: p.url })),
    evidence: f.evidence,
  };
}

/** Index by fingerprint; on duplicates keep the most severe observation. */
function indexByFingerprint(
  findings: ComparisonFindingInput[]
): Map<string, ComparisonFindingInput> {
  const map = new Map<string, ComparisonFindingInput>();
  for (const f of findings) {
    const existing = map.get(f.fingerprint);
    if (
      !existing ||
      (SEVERITY_ORDER[f.severity as Severity] ?? 9) <
        (SEVERITY_ORDER[existing.severity as Severity] ?? 9)
    ) {
      map.set(f.fingerprint, f);
    }
  }
  return map;
}

function groupCounts(
  items: { category: string; severity: string }[]
): ComparisonGroupCounts {
  const byCategory: Record<string, number> = {};
  const bySeverity: Record<string, number> = {};
  for (const item of items) {
    byCategory[item.category] = (byCategory[item.category] ?? 0) + 1;
    bySeverity[item.severity] = (bySeverity[item.severity] ?? 0) + 1;
  }
  return { total: items.length, byCategory, bySeverity };
}

function sortSnapshots(items: ComparisonFindingSnapshot[]): ComparisonFindingSnapshot[] {
  return items.sort((a, b) => {
    const sev =
      (SEVERITY_ORDER[a.severity as Severity] ?? 9) -
      (SEVERITY_ORDER[b.severity as Severity] ?? 9);
    return sev !== 0 ? sev : a.ruleId.localeCompare(b.ruleId);
  });
}

function comparabilityWarnings(
  baseline: ComparisonScanMeta,
  target: ComparisonScanMeta
): { warnings: ComparisonWarning[]; coverageReduced: boolean } {
  const warnings: ComparisonWarning[] = [];

  if (
    baseline.analyzerVersion &&
    target.analyzerVersion &&
    baseline.analyzerVersion !== target.analyzerVersion
  ) {
    warnings.push({
      code: 'analyzer_version_mismatch',
      message: `Analyzer version changed (${baseline.analyzerVersion} → ${target.analyzerVersion}); new/resolved findings may reflect rule changes, not site changes.`,
      details: { baseline: baseline.analyzerVersion, target: target.analyzerVersion },
    });
  }
  if (
    baseline.scannerVersion &&
    target.scannerVersion &&
    baseline.scannerVersion !== target.scannerVersion
  ) {
    warnings.push({
      code: 'scanner_version_mismatch',
      message: `Scanner version changed (${baseline.scannerVersion} → ${target.scannerVersion}); crawl coverage may differ.`,
      details: { baseline: baseline.scannerVersion, target: target.scannerVersion },
    });
  }
  if (baseline.targetUrl !== target.targetUrl) {
    warnings.push({
      code: 'target_url_mismatch',
      message: `Scans targeted different URLs (${baseline.targetUrl} vs ${target.targetUrl}); keep scope comparable for a valid before/after.`,
      details: { baseline: baseline.targetUrl, target: target.targetUrl },
    });
  }

  const differingConfig = CONFIG_FIELDS.filter(
    (field) =>
      baseline.config?.[field] !== undefined &&
      target.config?.[field] !== undefined &&
      baseline.config[field] !== target.config[field]
  );
  if (differingConfig.length > 0) {
    warnings.push({
      code: 'config_mismatch',
      message: `Scan config differed (${differingConfig
        .map((f) => `${f}: ${String(baseline.config?.[f])} → ${String(target.config?.[f])}`)
        .join(', ')}); scope may not be comparable.`,
      details: {
        fields: differingConfig.map((f) => ({
          field: f,
          baseline: baseline.config?.[f],
          target: target.config?.[f],
        })),
      },
    });
  }

  const baselinePages = baseline.stats?.pagesCrawled;
  const targetPages = target.stats?.pagesCrawled;
  let coverageReduced = false;
  if (baselinePages !== undefined && targetPages !== undefined && baselinePages !== targetPages) {
    coverageReduced = targetPages < baselinePages;
    warnings.push({
      code: coverageReduced ? 'coverage_reduced' : 'coverage_changed',
      message: coverageReduced
        ? `Target scan crawled fewer pages (${baselinePages} → ${targetPages}). Resolved findings may simply not have been re-observed — this delta is not proof of a fix.`
        : `Page coverage changed (${baselinePages} → ${targetPages} pages crawled); new findings may come from newly crawled pages.`,
      details: { baselinePages, targetPages },
    });
  }
  for (const [label, scan] of [
    ['Baseline', baseline],
    ['Target', target],
  ] as const) {
    if (scan.stats?.terminatedBy) {
      warnings.push({
        code: 'scan_terminated_early',
        message: `${label} scan terminated early (${scan.stats.terminatedBy}); its coverage is partial.`,
        details: { scan: label.toLowerCase(), terminatedBy: scan.stats.terminatedBy },
      });
    }
    if ((scan.stats?.pagesFailed ?? 0) > 0) {
      warnings.push({
        code: 'pages_failed',
        message: `${label} scan had ${scan.stats?.pagesFailed} failed page(s); findings on those pages could not be observed.`,
        details: { scan: label.toLowerCase(), pagesFailed: scan.stats?.pagesFailed },
      });
    }
  }
  if (!baseline.scores || !target.scores) {
    warnings.push({
      code: 'scores_missing',
      message: 'One or both scans have no stored scores; score deltas are unavailable.',
    });
  }

  return { warnings, coverageReduced };
}

export function compareScans(input: ComparisonInput): ComparisonResult {
  const { baseline, target } = input;
  const baselineByFp = indexByFingerprint(baseline.findings);
  const targetByFp = indexByFingerprint(target.findings);

  const resolved: ComparisonFindingSnapshot[] = [];
  const newFindings: ComparisonFindingSnapshot[] = [];
  const persisting: PersistingComparisonFinding[] = [];

  for (const [fp, baseFinding] of baselineByFp) {
    const targetFinding = targetByFp.get(fp);
    if (!targetFinding) {
      resolved.push(snapshot(baseFinding));
      continue;
    }
    const baseSnap = snapshot(baseFinding);
    const targetSnap = snapshot(targetFinding);
    const sevDelta = weight(targetFinding.severity) - weight(baseFinding.severity);
    persisting.push({
      fingerprint: fp,
      ruleId: targetFinding.ruleId,
      category: targetFinding.category,
      title: targetFinding.title,
      baseline: baseSnap,
      target: targetSnap,
      severityChange: sevDelta > 0 ? 'escalated' : sevDelta < 0 ? 'de_escalated' : null,
      affectedCountDelta: targetSnap.affectedCount - baseSnap.affectedCount,
    });
  }
  for (const [fp, targetFinding] of targetByFp) {
    if (!baselineByFp.has(fp)) newFindings.push(snapshot(targetFinding));
  }

  const escalated = persisting.filter((p) => p.severityChange === 'escalated');
  const deEscalated = persisting.filter((p) => p.severityChange === 'de_escalated');

  const improvementWeight =
    resolved.reduce((sum, f) => sum + weight(f.severity), 0) +
    deEscalated.reduce(
      (sum, p) => sum + (weight(p.baseline.severity) - weight(p.target.severity)),
      0
    );
  const regressionWeight =
    newFindings.reduce((sum, f) => sum + weight(f.severity), 0) +
    escalated.reduce(
      (sum, p) => sum + (weight(p.target.severity) - weight(p.baseline.severity)),
      0
    );

  const verdict: ComparisonVerdict =
    improvementWeight === 0 && regressionWeight === 0
      ? ComparisonVerdict.NO_CHANGE
      : regressionWeight === 0
        ? ComparisonVerdict.IMPROVED
        : improvementWeight === 0
          ? ComparisonVerdict.REGRESSED
          : ComparisonVerdict.MIXED;

  const { warnings, coverageReduced } = comparabilityWarnings(baseline.scan, target.scan);

  const baselineScores = baseline.scan.scores ?? null;
  const targetScores = target.scan.scores ?? null;
  const categories = new Set([
    ...Object.keys(baselineScores?.byCategory ?? {}),
    ...Object.keys(targetScores?.byCategory ?? {}),
  ]);
  const byCategory: Record<string, number | null> = {};
  for (const cat of categories) {
    const b = baselineScores?.byCategory?.[cat];
    const t = targetScores?.byCategory?.[cat];
    byCategory[cat] = b !== undefined && t !== undefined ? t - b : null;
  }

  const persistingCounts = groupCounts(
    persisting.map((p) => ({ category: p.category, severity: p.target.severity }))
  );

  return {
    verdict,
    summary: {
      baselineTotal: baselineByFp.size,
      targetTotal: targetByFp.size,
      resolved: groupCounts(sortSnapshots(resolved)),
      new: groupCounts(sortSnapshots(newFindings)),
      persisting: persistingCounts,
      escalated: groupCounts(
        escalated.map((p) => ({ category: p.category, severity: p.target.severity }))
      ),
      deEscalated: groupCounts(
        deEscalated.map((p) => ({ category: p.category, severity: p.target.severity }))
      ),
      improvementWeight,
      regressionWeight,
      coverageReduced,
      // A delta is only trustworthy as fix evidence when coverage did not
      // shrink and versions/config/target stayed comparable.
      reliable: warnings.length === 0,
    },
    scoreDeltas: {
      overall:
        baselineScores && targetScores ? targetScores.overall - baselineScores.overall : null,
      byCategory,
      baseline: baselineScores,
      target: targetScores,
    },
    warnings,
    groups: {
      resolved,
      new: newFindings,
      persisting: persisting.sort(
        (a, b) =>
          (SEVERITY_ORDER[a.target.severity as Severity] ?? 9) -
          (SEVERITY_ORDER[b.target.severity as Severity] ?? 9)
      ),
      escalated,
      deEscalated,
    },
  };
}
