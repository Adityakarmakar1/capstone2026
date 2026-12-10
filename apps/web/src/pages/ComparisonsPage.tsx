import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import clsx from 'clsx';
import {
  api,
  type Comparison,
  type ComparisonFindingSnapshot,
  type PersistingComparisonFinding,
  type Scan,
} from '../api.ts';
import { EmptyState, SkeletonRows } from '../components/UIKit.tsx';
import { useToast } from '../components/Toast.tsx';

const VERDICT_META: Record<Comparison['verdict'], { label: string; classes: string }> = {
  improved: { label: 'Improved', classes: 'bg-green-100 text-green-700' },
  regressed: { label: 'Regressed', classes: 'bg-red-100 text-red-700' },
  mixed: { label: 'Mixed', classes: 'bg-amber-100 text-amber-700' },
  no_change: { label: 'No change', classes: 'bg-gray-100 text-gray-600' },
};

const SEVERITY_CLASSES: Record<string, string> = {
  critical: 'bg-red-100 text-red-700',
  high: 'bg-orange-100 text-orange-700',
  medium: 'bg-yellow-100 text-yellow-700',
  low: 'bg-blue-100 text-blue-700',
  info: 'bg-gray-100 text-gray-600',
};

function scanLabel(scan: Scan): string {
  const when = format(new Date(scan.createdAt), 'dd MMM yyyy, HH:mm');
  const score = scan.scores ? ` · score ${scan.scores.overall}` : '';
  const pages = scan.stats ? ` · ${scan.stats.pagesCrawled} pages` : '';
  return `${when}${score}${pages}`;
}

export default function ComparisonsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [baselineId, setBaselineId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [selected, setSelected] = useState<Comparison | null>(null);

  const { data: projectData } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api.projects.get(projectId!),
    enabled: !!projectId,
  });
  const { data: scansData, isLoading: scansLoading } = useQuery({
    queryKey: ['project-scans', projectId],
    queryFn: () => api.projects.scans(projectId!),
    enabled: !!projectId,
  });
  const { data: historyData } = useQuery({
    queryKey: ['comparisons', projectId],
    queryFn: () => api.comparisons.list(projectId!),
    enabled: !!projectId,
  });

  const comparableScans = useMemo(
    () =>
      (scansData?.data ?? []).filter(
        (s) => s.status === 'completed' && s.analysisStatus === 'completed'
      ),
    [scansData]
  );

  // Default: newest completed scan as target, the one before it as baseline.
  useEffect(() => {
    if (comparableScans.length >= 2 && !baselineId && !targetId) {
      setTargetId(comparableScans[0].id);
      setBaselineId(comparableScans[1].id);
    }
  }, [comparableScans, baselineId, targetId]);

  const { mutate: createComparison, isPending } = useMutation({
    mutationFn: () =>
      api.comparisons.create(projectId!, { baselineScanId: baselineId, targetScanId: targetId }),
    onSuccess: (res) => {
      setSelected(res.data);
      qc.invalidateQueries({ queryKey: ['comparisons', projectId] });
      toast('Comparison created', 'success');
    },
    onError: (err: any) => toast(err.message || 'Comparison failed', 'error'),
  });

  const { mutate: loadComparison } = useMutation({
    mutationFn: (id: string) => api.comparisons.get(id),
    onSuccess: (res) => setSelected(res.data),
    onError: (err: any) => toast(err.message || 'Failed to load comparison', 'error'),
  });

  const project = projectData?.data;
  const history = historyData?.data ?? [];
  const canCompare = baselineId && targetId && baselineId !== targetId && !isPending;

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-6 animate-fade-in">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-text-muted">
        <Link to="/projects" className="hover:text-text-primary transition-colors">Projects</Link>
        <span aria-hidden="true">›</span>
        <span className="text-text-primary font-medium truncate max-w-xs">
          {project?.name ?? 'Project'} · Before / After
        </span>
      </nav>

      <div>
        <h1 className="text-2xl font-bold text-text-primary">Before / After Validation</h1>
        <p className="text-sm text-text-muted mt-1">
          Compare two completed scans by finding fingerprint to see what was resolved, what is
          new, and what regressed. A finding counts as resolved only when it is no longer
          observed — marking it fixed manually is not proof.
        </p>
      </div>

      {scansLoading ? (
        <SkeletonRows count={3} />
      ) : comparableScans.length < 2 ? (
        <EmptyState
          title="Need two completed scans"
          description={`This project has ${comparableScans.length} completed, analyzed scan(s). Run another scan after making changes, then compare it against the earlier one.`}
          action={
            <Link to="/projects" className="btn-primary">Back to projects</Link>
          }
        />
      ) : (
        <div className="card space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="baseline-scan" className="label">Baseline (before)</label>
              <select
                id="baseline-scan"
                className="input"
                value={baselineId}
                onChange={(e) => setBaselineId(e.target.value)}
              >
                {comparableScans.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.id === targetId}>
                    {scanLabel(s)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="target-scan" className="label">Target (after)</label>
              <select
                id="target-scan"
                className="input"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                {comparableScans.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.id === baselineId}>
                    {scanLabel(s)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button
            id="create-comparison-btn"
            className="btn-primary"
            disabled={!canCompare}
            onClick={() => createComparison()}
          >
            {isPending ? 'Comparing…' : 'Compare scans'}
          </button>
        </div>
      )}

      {selected && <ComparisonDetail comparison={selected} />}

      {history.length > 0 && (
        <div className="card">
          <h2 className="text-sm font-semibold text-text-secondary mb-4">Comparison history</h2>
          <ul className="divide-y divide-border">
            {history.map((c) => (
              <li key={c.id}>
                <button
                  className="w-full flex items-center gap-3 py-3 text-left hover:bg-surface-muted rounded-lg px-2 transition-colors"
                  onClick={() => loadComparison(c.id)}
                >
                  <span className={clsx('chip', VERDICT_META[c.verdict].classes)}>
                    {VERDICT_META[c.verdict].label}
                  </span>
                  <span className="text-sm text-text-primary flex-1">
                    {c.summary.resolved.total} resolved · {c.summary.new.total} new ·{' '}
                    {c.summary.persisting.total} persisting
                    {c.scoreDeltas.overall !== null &&
                      ` · score ${c.scoreDeltas.overall >= 0 ? '+' : ''}${c.scoreDeltas.overall}`}
                  </span>
                  {c.warnings.length > 0 && (
                    <span className="chip bg-amber-100 text-amber-700">
                      {c.warnings.length} warning{c.warnings.length > 1 ? 's' : ''}
                    </span>
                  )}
                  <span className="text-xs text-text-muted">
                    {format(new Date(c.createdAt), 'dd MMM, HH:mm')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ComparisonDetail({ comparison }: { comparison: Comparison }) {
  const { summary, scoreDeltas, warnings, groups } = comparison;
  const verdict = VERDICT_META[comparison.verdict];

  return (
    <div className="space-y-6">
      {/* Verdict + counts */}
      <div className="card">
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <span className={clsx('chip text-sm px-3 py-1', verdict.classes)}>{verdict.label}</span>
          {summary.coverageReduced && (
            <span className="chip bg-amber-100 text-amber-700">
              Coverage reduced — not proof of a fix
            </span>
          )}
          <span className="text-xs text-text-muted">
            {comparison.baseline &&
              `Baseline ${format(new Date(comparison.baseline.createdAt), 'dd MMM HH:mm')} (${comparison.baseline.pagesCrawled} pages)`}
            {comparison.target &&
              ` → Target ${format(new Date(comparison.target.createdAt), 'dd MMM HH:mm')} (${comparison.target.pagesCrawled} pages)`}
          </span>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <CountCard label="Resolved" value={summary.resolved.total} color="text-green-600" />
          <CountCard label="New" value={summary.new.total} color="text-red-600" />
          <CountCard label="Persisting" value={summary.persisting.total} color="text-text-primary" />
          <CountCard label="Escalated" value={summary.escalated.total} color="text-orange-600" />
          <CountCard
            label="Score delta"
            value={
              scoreDeltas.overall === null
                ? '—'
                : `${scoreDeltas.overall >= 0 ? '+' : ''}${scoreDeltas.overall}`
            }
            color={
              scoreDeltas.overall === null || scoreDeltas.overall === 0
                ? 'text-text-primary'
                : scoreDeltas.overall > 0
                  ? 'text-green-600'
                  : 'text-red-600'
            }
          />
        </div>

        {Object.keys(scoreDeltas.byCategory).length > 0 && (
          <div className="flex flex-wrap gap-2 mt-4">
            {Object.entries(scoreDeltas.byCategory).map(([cat, delta]) => (
              <span key={cat} className="chip bg-surface-muted text-text-secondary capitalize">
                {cat}: {delta === null ? '—' : `${delta >= 0 ? '+' : ''}${delta}`}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Comparability warnings */}
      {warnings.length > 0 && (
        <div className="card border-amber-200 bg-amber-50" role="alert">
          <h2 className="text-sm font-semibold text-amber-800 mb-2">
            Comparability warnings — read deltas with care
          </h2>
          <ul className="list-disc pl-5 space-y-1 text-sm text-amber-800">
            {warnings.map((w) => (
              <li key={w.code}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}

      {groups && (
        <>
          <FindingGroup
            title="Resolved (observed before, absent after)"
            empty="Nothing resolved between these scans."
            items={groups.resolved}
          />
          <FindingGroup
            title="New (absent before, observed after)"
            empty="No new findings."
            items={groups.new}
          />
          <PersistingGroup items={groups.persisting} />
        </>
      )}
    </div>
  );
}

function CountCard({ label, value, color }: { label: string; value: number | string; color: string }) {
  return (
    <div className="rounded-xl bg-surface-muted px-4 py-3 text-center">
      <div className={clsx('text-2xl font-bold', color)}>{value}</div>
      <div className="text-xs text-text-muted mt-0.5">{label}</div>
    </div>
  );
}

function SeverityChip({ severity }: { severity: string }) {
  return (
    <span className={clsx('chip capitalize', SEVERITY_CLASSES[severity] ?? SEVERITY_CLASSES.info)}>
      {severity}
    </span>
  );
}

function FindingGroup({
  title,
  empty,
  items,
}: {
  title: string;
  empty: string;
  items: ComparisonFindingSnapshot[];
}) {
  return (
    <div className="card">
      <h2 className="text-sm font-semibold text-text-secondary mb-3">
        {title} ({items.length})
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-text-muted">{empty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((f) => (
            <li key={f.fingerprint} className="py-3 flex items-start gap-3">
              <SeverityChip severity={f.severity} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-text-primary">{f.title}</div>
                <div className="text-xs text-text-muted mt-0.5">
                  {f.ruleId} · <span className="capitalize">{f.category}</span> ·{' '}
                  {f.affectedCount} page{f.affectedCount === 1 ? '' : 's'}
                  {f.affectedPages[0] && (
                    <>
                      {' · '}
                      <span className="truncate">{f.affectedPages[0].url}</span>
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PersistingGroup({ items }: { items: PersistingComparisonFinding[] }) {
  return (
    <div className="card">
      <h2 className="text-sm font-semibold text-text-secondary mb-3">
        Persisting (observed in both) ({items.length})
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-text-muted">No findings persist across both scans.</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((f) => (
            <li key={f.fingerprint} className="py-3 flex items-start gap-3">
              <SeverityChip severity={f.target.severity} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-text-primary flex items-center gap-2 flex-wrap">
                  {f.title}
                  {f.severityChange === 'escalated' && (
                    <span className="chip bg-red-100 text-red-700">
                      escalated {f.baseline.severity} → {f.target.severity}
                    </span>
                  )}
                  {f.severityChange === 'de_escalated' && (
                    <span className="chip bg-green-100 text-green-700">
                      de-escalated {f.baseline.severity} → {f.target.severity}
                    </span>
                  )}
                </div>
                <div className="text-xs text-text-muted mt-0.5">
                  {f.ruleId} · <span className="capitalize">{f.category}</span> ·{' '}
                  {f.baseline.affectedCount} → {f.target.affectedCount} pages
                  {f.target.affectedPages[0] && <> · {f.target.affectedPages[0].url}</>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
