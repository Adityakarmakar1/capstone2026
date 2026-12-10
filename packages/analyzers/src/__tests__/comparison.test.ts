import { describe, it, expect } from 'vitest';
import { compareScans, comparisonRejectionReasons } from '../comparison.js';
import type {
  ComparisonFindingInput,
  ComparisonScanMeta,
} from '@siteiq/shared';

function scan(overrides: Partial<ComparisonScanMeta> = {}): ComparisonScanMeta {
  return {
    id: 'scan-a',
    projectId: 'proj-1',
    targetUrl: 'https://example.com',
    status: 'completed',
    analysisStatus: 'completed',
    scannerVersion: '0.1.0',
    analyzerVersion: '0.3.0',
    scores: {
      overall: 80,
      byCategory: { seo: 70, security: 90 },
      countsBySeverity: {},
      totalFindings: 0,
    },
    config: {
      maxPages: 25,
      navigationTimeoutMs: 20000,
      totalTimeoutMs: 300000,
      concurrency: 2,
      queryStringPolicy: 'sorted_capped',
      maxQueryVariantsPerPath: 3,
      respectRobotsTxt: true,
      externalMetrics: false,
      assessmentMode: 'external',
    },
    stats: { pagesCrawled: 10, pagesFailed: 0, pagesSkipped: 0, terminatedBy: null },
    ...overrides,
  };
}

function finding(
  fingerprint: string,
  overrides: Partial<ComparisonFindingInput> = {}
): ComparisonFindingInput {
  return {
    fingerprint,
    ruleId: `rule.${fingerprint}`,
    category: 'seo',
    severity: 'medium',
    title: `Finding ${fingerprint}`,
    status: 'open',
    affectedCount: 1,
    affectedPages: [{ pageId: 'p1', url: 'https://example.com/' }],
    ...overrides,
  };
}

const input = (
  baselineFindings: ComparisonFindingInput[],
  targetFindings: ComparisonFindingInput[],
  baselineScan = scan(),
  targetScan = scan({ id: 'scan-b' })
) => ({
  baseline: { scan: baselineScan, findings: baselineFindings },
  target: { scan: targetScan, findings: targetFindings },
});

describe('compareScans classification', () => {
  it('classifies resolved, new and persisting by fingerprint', () => {
    const result = compareScans(
      input(
        [finding('gone'), finding('stays')],
        [finding('stays'), finding('fresh', { category: 'security', severity: 'high' })]
      )
    );
    expect(result.groups.resolved.map((f) => f.fingerprint)).toEqual(['gone']);
    expect(result.groups.new.map((f) => f.fingerprint)).toEqual(['fresh']);
    expect(result.groups.persisting.map((f) => f.fingerprint)).toEqual(['stays']);
    expect(result.summary.baselineTotal).toBe(2);
    expect(result.summary.targetTotal).toBe(2);
    expect(result.summary.new.byCategory).toEqual({ security: 1 });
    expect(result.summary.new.bySeverity).toEqual({ high: 1 });
    expect(result.summary.resolved.byCategory).toEqual({ seo: 1 });
  });

  it('manual fixed status does not resolve a still-observed finding', () => {
    const result = compareScans(
      input([finding('x')], [finding('x', { status: 'fixed' })])
    );
    expect(result.summary.resolved.total).toBe(0);
    expect(result.summary.persisting.total).toBe(1);
    expect(result.verdict).toBe('no_change');
  });

  it('detects escalated and de-escalated persisting findings', () => {
    const result = compareScans(
      input(
        [finding('up', { severity: 'low' }), finding('down', { severity: 'critical' })],
        [finding('up', { severity: 'high' }), finding('down', { severity: 'medium' })]
      )
    );
    expect(result.groups.escalated.map((f) => f.fingerprint)).toEqual(['up']);
    expect(result.groups.deEscalated.map((f) => f.fingerprint)).toEqual(['down']);
    expect(result.summary.escalated.total).toBe(1);
    expect(result.summary.deEscalated.total).toBe(1);
    // improvement 25-7=18, regression 15-3=12 → both move → mixed
    expect(result.summary.improvementWeight).toBe(18);
    expect(result.summary.regressionWeight).toBe(12);
    expect(result.verdict).toBe('mixed');
  });

  it('dedupes duplicate fingerprints keeping the most severe', () => {
    const result = compareScans(
      input([finding('x', { severity: 'low' }), finding('x', { severity: 'high' })], [])
    );
    expect(result.summary.baselineTotal).toBe(1);
    expect(result.groups.resolved[0].severity).toBe('high');
  });
});

describe('compareScans verdict', () => {
  it('improved when findings only resolve', () => {
    const result = compareScans(input([finding('a'), finding('b')], [finding('b')]));
    expect(result.verdict).toBe('improved');
    expect(result.summary.regressionWeight).toBe(0);
  });

  it('regressed when findings only appear', () => {
    const result = compareScans(input([finding('a')], [finding('a'), finding('b')]));
    expect(result.verdict).toBe('regressed');
  });

  it('mixed when fixes and regressions both happen, even if net positive', () => {
    const result = compareScans(
      input(
        [finding('big', { severity: 'critical' })],
        [finding('small', { severity: 'low' })]
      )
    );
    expect(result.summary.improvementWeight).toBe(25);
    expect(result.summary.regressionWeight).toBe(3);
    expect(result.verdict).toBe('mixed');
  });

  it('no_change for identical finding sets', () => {
    const result = compareScans(input([finding('a')], [finding('a')]));
    expect(result.verdict).toBe('no_change');
    expect(result.warnings).toEqual([]);
    expect(result.summary.reliable).toBe(true);
  });

  it('computes overall and per-category score deltas', () => {
    const result = compareScans(
      input(
        [],
        [],
        scan(),
        scan({
          id: 'scan-b',
          scores: {
            overall: 88,
            byCategory: { seo: 85, security: 90 },
            countsBySeverity: {},
            totalFindings: 0,
          },
        })
      )
    );
    expect(result.scoreDeltas.overall).toBe(8);
    expect(result.scoreDeltas.byCategory).toEqual({ seo: 15, security: 0 });
  });
});

describe('comparability warnings', () => {
  it('flags reduced coverage and marks the result unreliable', () => {
    const result = compareScans(
      input(
        [finding('a')],
        [],
        scan(),
        scan({
          id: 'scan-b',
          stats: { pagesCrawled: 4, pagesFailed: 0, pagesSkipped: 0, terminatedBy: null },
        })
      )
    );
    expect(result.summary.coverageReduced).toBe(true);
    expect(result.summary.reliable).toBe(false);
    expect(result.warnings.map((w) => w.code)).toContain('coverage_reduced');
    expect(result.warnings[0].message).toMatch(/not proof of a fix/);
  });

  it('flags version, config and target mismatches', () => {
    const result = compareScans(
      input(
        [],
        [],
        scan(),
        scan({
          id: 'scan-b',
          analyzerVersion: '0.4.0',
          scannerVersion: '0.2.0',
          targetUrl: 'https://example.com/other',
          config: { ...scan().config, maxPages: 5 },
        })
      )
    );
    const codes = result.warnings.map((w) => w.code);
    expect(codes).toContain('analyzer_version_mismatch');
    expect(codes).toContain('scanner_version_mismatch');
    expect(codes).toContain('target_url_mismatch');
    expect(codes).toContain('config_mismatch');
    expect(result.summary.reliable).toBe(false);
  });

  it('flags early termination and failed pages', () => {
    const result = compareScans(
      input(
        [],
        [],
        scan(),
        scan({
          id: 'scan-b',
          stats: { pagesCrawled: 10, pagesFailed: 2, pagesSkipped: 0, terminatedBy: 'total_timeout' },
        })
      )
    );
    const codes = result.warnings.map((w) => w.code);
    expect(codes).toContain('scan_terminated_early');
    expect(codes).toContain('pages_failed');
  });
});

describe('comparisonRejectionReasons', () => {
  it('accepts two completed scans of one project', () => {
    expect(comparisonRejectionReasons(scan(), scan({ id: 'scan-b' }))).toEqual([]);
  });

  it('rejects different projects', () => {
    const reasons = comparisonRejectionReasons(scan(), scan({ id: 'scan-b', projectId: 'proj-2' }));
    expect(reasons.join(' ')).toMatch(/different projects/);
  });

  it('rejects non-completed and unanalyzed scans', () => {
    expect(
      comparisonRejectionReasons(scan({ status: 'canceled' }), scan({ id: 'scan-b' })).join(' ')
    ).toMatch(/not 'completed'/);
    expect(
      comparisonRejectionReasons(scan(), scan({ id: 'scan-b', analysisStatus: 'running' })).join(' ')
    ).toMatch(/analysis is 'running'/);
  });

  it('rejects comparing a scan with itself', () => {
    expect(comparisonRejectionReasons(scan(), scan()).join(' ')).toMatch(/same scan/);
  });
});
