import { useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow, format } from 'date-fns';
import clsx from 'clsx';
import { api, type Page } from '../api.ts';
import { StatusChip, ProgressRing, CopyButton, SkeletonRows, EmptyState } from '../components/UIKit.tsx';
import { useToast } from '../components/Toast.tsx';

const RUNNING_POLL_MS = 2000;
const QUEUED_POLL_MS  = 3000;

const CATEGORY_META = [
  { id: 'seo',           label: 'SEO',           color: '#5B9CF2' },
  { id: 'security',      label: 'Security',      color: '#F25C93' },
  { id: 'performance',   label: 'Performance',   color: '#F5B800' },
  { id: 'accessibility', label: 'Accessibility', color: '#3DBE94' },
  { id: 'ux',            label: 'UX',            color: '#8B5CF6' },
  { id: 'content',       label: 'Content',       color: '#14B8A6' },
  { id: 'ecommerce',     label: 'E-commerce',    color: '#F97316' },
];

function scoreColor(score: number): string {
  if (score >= 85) return '#3DBE94';
  if (score >= 60) return '#F5B800';
  return '#EF4444';
}

export default function ScanDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [pageNum, setPageNum]   = useState(1);
  const [search, setSearch]     = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showCancel, setShowCancel] = useState(false);

  const isTerminal = (s?: string) =>
    s === 'completed' || s === 'failed' || s === 'canceled';

  const { data: scanData, isLoading: scanLoading } = useQuery({
    queryKey: ['scan', id],
    queryFn: () => api.scans.get(id!),
    refetchInterval: (q) => {
      const scan = q.state.data?.data;
      if (!scan) return QUEUED_POLL_MS;
      if (!isTerminal(scan.status)) return scan.status === 'running' ? RUNNING_POLL_MS : QUEUED_POLL_MS;
      if (scan.analysisStatus === 'pending' || scan.analysisStatus === 'running') return RUNNING_POLL_MS;
      return false;
    },
    enabled: !!id,
  });

  const scan = scanData?.data;

  const { data: pagesData, isLoading: pagesLoading } = useQuery({
    queryKey: ['scan-pages', id, pageNum, search, statusFilter],
    queryFn: () => api.scans.pages(id!, { page: pageNum, limit: 20, status: statusFilter || undefined, search: search || undefined }),
    enabled: !!id && (scan?.status === 'running' || scan?.status === 'completed' || scan?.status === 'canceled'),
    refetchInterval: scan?.status === 'running' ? 3000 : false,
  });

  const { mutate: cancelScan, isPending: canceling } = useMutation({
    mutationFn: () => api.scans.cancel(id!),
    onSuccess: () => {
      toast('Cancellation requested', 'info');
      qc.invalidateQueries({ queryKey: ['scan', id] });
      setShowCancel(false);
    },
    onError: (err: any) => toast(err.message || 'Cancel failed', 'error'),
  });

  const { mutate: triggerAnalyze, isPending: analyzing } = useMutation({
    mutationFn: () => api.scans.analyze(id!),
    onSuccess: () => {
      toast('Re-analysis queued (using stored observations)', 'success');
      qc.invalidateQueries({ queryKey: ['scan', id] });
    },
    onError: (err: any) => toast(err.message || 'Analysis failed', 'error'),
  });

  if (scanLoading) return <ScanDetailSkeleton />;
  if (!scan) return (
    <div className="max-w-4xl mx-auto px-4 py-8">
      <div className="card border-red-200 bg-red-50 text-red-700">Scan not found.</div>
    </div>
  );

  const stats = scan.stats;
  const totalPages = (stats.pagesCrawled ?? 0) + (stats.pagesFailed ?? 0) + (stats.pagesSkipped ?? 0);
  const maxPages = scan.config.maxPages;
  const scores = scan.scores;
  const canAnalyze = scan.status === 'completed' || scan.status === 'canceled';
  const analysisInFlight = scan.analysisStatus === 'pending' || scan.analysisStatus === 'running' || analyzing;

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-6 animate-fade-in">

      {/* ── Breadcrumb ── */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-text-muted">
        <Link to="/projects" className="hover:text-text-primary transition-colors">Projects</Link>
        <ChevronRight />
        <span className="text-text-primary font-medium truncate max-w-xs">{scan.targetUrl}</span>
      </nav>

      {/* ── Header Card ── */}
      <div className="card">
        <div className="flex flex-wrap items-start gap-4 justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3 flex-wrap">
              <StatusChip status={scan.status} />
              {scan.cancelRequestedAt && scan.status === 'running' && (
                <span className="chip bg-orange-100 text-orange-700">Canceling…</span>
              )}
              {scan.analysisStatus && (
                <span className={clsx(
                  'chip',
                  scan.analysisStatus === 'completed' && 'bg-brand-purple/10 text-brand-purple',
                  (scan.analysisStatus === 'pending' || scan.analysisStatus === 'running') && 'bg-blue-100 text-blue-700',
                  scan.analysisStatus === 'failed' && 'bg-red-100 text-red-700',
                )}>
                  Analysis: {scan.analysisStatus}
                </span>
              )}
            </div>
            <h1 className="text-xl font-bold text-text-primary mt-2 truncate">{scan.targetUrl}</h1>
            <div className="flex items-center gap-4 mt-2 flex-wrap">
              <CopyButton value={scan.id} label={`ID: ${scan.id.slice(0, 8)}…`} />
              <span className="text-xs text-text-muted">
                Crawler v{scan.scannerVersion}{scan.analyzerVersion ? ` · Analyzer v${scan.analyzerVersion}` : ''} · {scan.config.assessmentMode}
              </span>
              {scan.startedAt && (
                <span className="text-xs text-text-muted">
                  Started {formatDistanceToNow(new Date(scan.startedAt), { addSuffix: true })}
                </span>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {canAnalyze && (
              <>
                <button
                  id="reanalyze-btn"
                  className="btn-secondary"
                  disabled={analysisInFlight}
                  onClick={() => triggerAnalyze()}
                  title="Run rules against stored observations without re-crawling"
                >
                  {analysisInFlight ? 'Analyzing…' : 'Re-analyze'}
                </button>
                <Link
                  id="view-findings-btn"
                  to={`/scans/${scan.id}/findings`}
                  className="btn-primary"
                >
                  View Findings{scores ? ` (${scores.totalFindings})` : ''}
                </Link>
                <Link
                  to={`/projects/${scan.projectId}/comparisons`}
                  className="btn-secondary"
                >
                  Before / After
                </Link>
              </>
            )}

            {!isTerminal(scan.status) && !scan.cancelRequestedAt && (
              <button
                id="cancel-scan-btn"
                className="btn-danger"
                onClick={() => setShowCancel(true)}
              >
                <StopIcon /> Cancel
              </button>
            )}
          </div>
        </div>

        {/* Error banner */}
        {scan.errorMessage && (
          <div className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">
            <strong className="font-semibold">{scan.errorCode}: </strong>{scan.errorMessage}
          </div>
        )}
      </div>

      {/* ── Site Overview & Score Rings ── */}
      {canAnalyze && (
        <div className="card space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-text-secondary">Site Audit Overview</h2>
              <p className="text-xs text-text-muted mt-0.5">
                {scores
                  ? 'Weighted 0–100 health scores normalized by crawled page count. Click any category to filter findings.'
                  : analysisInFlight
                    ? 'Running analyzer rules against stored observations…'
                    : 'No analysis results yet. Click Re-analyze to evaluate stored observations.'}
              </p>
            </div>
            {scores && (
              <div className="flex items-center gap-2 text-xs">
                {(['critical', 'high', 'medium', 'low', 'info'] as const).map((sev) => {
                  const count = scores.countsBySeverity?.[sev] ?? 0;
                  if (count === 0) return null;
                  return <SeverityPill key={sev} severity={sev} count={count} />;
                })}
              </div>
            )}
          </div>

          {scores ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-4">
              {/* Overall score */}
              <button
                type="button"
                onClick={() => navigate(`/scans/${scan.id}/findings`)}
                className="rounded-2xl border border-border bg-surface-muted/60 p-4 flex flex-col items-center justify-center gap-2 hover:border-brand-pink transition-colors"
              >
                <div className="relative flex items-center justify-center">
                  <ProgressRing value={scores.overall} max={100} size={76} strokeWidth={7} color={scoreColor(scores.overall)} />
                  <span className="absolute text-lg font-bold text-text-primary">{scores.overall}</span>
                </div>
                <span className="text-xs font-semibold text-text-primary">Overall</span>
              </button>

              {/* Category scores */}
              {CATEGORY_META.filter((cat) => cat.id !== 'ecommerce' || scores.byCategory?.ecommerce !== undefined).map((cat) => {
                const val = scores.byCategory?.[cat.id] ?? 100;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => navigate(`/scans/${scan.id}/findings?category=${cat.id}`)}
                    className="rounded-2xl border border-border bg-white p-4 flex flex-col items-center justify-center gap-2 hover:border-brand-pink transition-colors"
                  >
                    <div className="relative flex items-center justify-center">
                      <ProgressRing value={val} max={100} size={68} strokeWidth={6} color={cat.color} />
                      <span className="absolute text-base font-bold text-text-primary">{val}</span>
                    </div>
                    <span className="text-xs font-medium text-text-secondary">{cat.label}</span>
                  </button>
                );
              })}
            </div>
          ) : analysisInFlight ? (
            <div className="grid grid-cols-4 lg:grid-cols-7 gap-4">
              {[...Array(7)].map((_, i) => <div key={i} className="skeleton h-28" />)}
            </div>
          ) : null}
        </div>
      )}

      {/* ── Scope / coverage + external metrics ── */}
      {scan.scope && (
        <div className="card space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-text-secondary">Scope & Coverage</h2>
            <p className="text-xs text-text-muted mt-0.5">
              {scan.scope.assessmentMode} assessment of {scan.scope.targetUrl} — {scan.scope.pagesCrawled} page(s) crawled,
              {' '}{scan.scope.pagesFailed} failed, {scan.scope.pagesSkipped} skipped. This is an external observation report,
              not an exhaustive security verdict.
            </p>
          </div>
          <div className="grid md:grid-cols-2 gap-4 text-sm">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">Checks run</h3>
              <ul className="space-y-1 text-text-secondary">
                {scan.scope.checksRun.length
                  ? scan.scope.checksRun.map((check) => <li key={check}>✓ {check}</li>)
                  : <li>No checks recorded yet.</li>}
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">Not run</h3>
              <ul className="space-y-1 text-text-secondary">
                {scan.scope.checksNotRun.map((item) => (
                  <li key={item.check}>— {item.check}: <span className="text-text-muted">{item.reason}</span></li>
                ))}
              </ul>
            </div>
          </div>
          {scan.externalMetrics && !scan.externalMetrics.error && (
            <div className="rounded-xl border border-border bg-surface-muted p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                External metrics — {scan.externalMetrics.source} ({scan.externalMetrics.strategy})
              </h3>
              {scan.externalMetrics.lab?.scores && (
                <p className="text-sm text-text-secondary">
                  <strong className="text-text-primary">Lab (Lighthouse):</strong>{' '}
                  {Object.entries(scan.externalMetrics.lab.scores)
                    .map(([key, value]) => `${key.replace(/-/g, ' ')} ${value ?? '—'}`)
                    .join(' · ')}
                </p>
              )}
              <p className="text-sm text-text-secondary">
                <strong className="text-text-primary">Field (CrUX):</strong>{' '}
                {scan.externalMetrics.field
                  ? `overall ${scan.externalMetrics.field.overallCategory ?? '—'}`
                  : 'no field data available for this URL'}
              </p>
              <p className="text-xs text-text-muted">Lab and field data are labelled separately and kept apart from SiteIQ findings.</p>
            </div>
          )}
        </div>
      )}

      {/* ── Progress Row ── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="card flex items-center gap-4 col-span-2 md:col-span-1">
          <ProgressRing
            value={stats.pagesCrawled}
            max={Math.max(maxPages, totalPages, 1)}
            color="#5B9CF2"
          />
          <div>
            <p className="text-2xl font-bold text-text-primary">{stats.pagesCrawled}</p>
            <p className="text-xs text-text-muted">Pages crawled</p>
          </div>
        </div>

        <StatCard label="Queued" value={stats.pagesQueued} color="text-brand-yellow" />
        <StatCard label="Failed" value={stats.pagesFailed} color="text-red-500" />
        <StatCard label="Skipped" value={stats.pagesSkipped} color="text-text-muted" />
      </div>

      {/* ── Budgets panel ── */}
      <div className="card">
        <h2 className="text-sm font-semibold text-text-secondary mb-4">Scan Budgets</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
          <BudgetItem label="Max pages" value={maxPages} used={totalPages} terminated={stats.terminatedBy === 'total_timeout'} />
          <BudgetItem label="Nav timeout" value={`${scan.config.navigationTimeoutMs / 1000}s`} />
          <BudgetItem label="Total timeout" value={`${scan.config.totalTimeoutMs / 1000}s`} terminated={stats.terminatedBy === 'total_timeout'} />
          <BudgetItem label="Concurrency" value={scan.config.concurrency} />
        </div>
        {stats.terminatedBy && (
          <p className="text-xs text-brand-orange mt-3 font-medium">
            ⚠ Scan terminated by: <strong>{stats.terminatedBy}</strong> — partial results retained.
          </p>
        )}
      </div>

      {/* ── Live Timeline ── */}
      {stats.events?.length > 0 && (
        <div className="card">
          <h2 className="text-sm font-semibold text-text-secondary mb-4">Timeline</h2>
          <ol className="relative border-l border-border space-y-4 ml-3">
            {stats.events.slice().reverse().slice(0, 10).map((ev, i) => (
              <li key={i} className="pl-6 relative">
                <span className="absolute left-0 top-1.5 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-brand-blue border-2 border-white" />
                <p className="text-sm text-text-primary">{ev.message}</p>
                <p className="text-xs text-text-muted mt-0.5">
                  {format(new Date(ev.timestamp), 'HH:mm:ss')}
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* ── Pages table ── */}
      <div className="card">
        <div className="flex flex-wrap items-center gap-3 mb-5">
          <h2 className="text-sm font-semibold text-text-secondary flex-1">Crawled Pages</h2>

          <input
            id="pages-search"
            type="search"
            className="input !w-48"
            placeholder="Filter URL…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPageNum(1); }}
            aria-label="Filter pages by URL"
          />

          <select
            id="pages-status-filter"
            className="input !w-36"
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPageNum(1); }}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            <option value="ok">OK</option>
            <option value="error">Error</option>
            <option value="skipped">Skipped</option>
          </select>
        </div>

        {pagesLoading ? (
          <SkeletonRows count={5} />
        ) : !pagesData?.data?.length ? (
          <EmptyState
            title="No pages yet"
            description={scan.status === 'queued' ? 'Waiting for worker to pick up the scan…' : 'No pages match your filter.'}
          />
        ) : (
          <div className="overflow-x-auto -mx-6 px-6">
            <table className="w-full text-sm border-collapse" aria-label="Crawled pages">
              <thead>
                <tr className="text-left border-b border-border">
                  <th className="py-3 pr-4 font-medium text-text-secondary">URL</th>
                  <th className="py-3 pr-4 font-medium text-text-secondary w-20">Code</th>
                  <th className="py-3 pr-4 font-medium text-text-secondary w-24">Status</th>
                  <th className="py-3 pr-4 font-medium text-text-secondary w-24">Load</th>
                  <th className="py-3 font-medium text-text-secondary w-16">Depth</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {pagesData.data.map((page) => (
                  <PageRow key={page.id} page={page} />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pagesData?.pagination && pagesData.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between mt-5 text-sm text-text-muted">
            <span>{pagesData.pagination.total} total pages</span>
            <div className="flex gap-2">
              <button
                className="btn-secondary !py-1 !px-3"
                disabled={pageNum <= 1}
                onClick={() => setPageNum((p) => p - 1)}
              >← Prev</button>
              <span className="px-3 py-1">{pageNum} / {pagesData.pagination.totalPages}</span>
              <button
                className="btn-secondary !py-1 !px-3"
                disabled={pageNum >= pagesData.pagination.totalPages}
                onClick={() => setPageNum((p) => p + 1)}
              >Next →</button>
            </div>
          </div>
        )}
      </div>

      {/* ── Cancel confirm modal ── */}
      {showCancel && (
        <div
          role="dialog" aria-modal="true" aria-labelledby="cancel-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
          onClick={(e) => e.target === e.currentTarget && setShowCancel(false)}
        >
          <div className="card max-w-sm w-full animate-slide-up">
            <h2 id="cancel-dialog-title" className="font-bold text-lg mb-2">Cancel Scan?</h2>
            <p className="text-sm text-text-secondary mb-6">
              Pages crawled so far will be preserved. The scan will transition to <strong>canceled</strong>.
            </p>
            <div className="flex gap-3">
              <button className="btn-secondary flex-1" onClick={() => setShowCancel(false)}>Keep running</button>
              <button id="confirm-cancel-btn" className="btn-danger flex-1" onClick={() => cancelScan()} disabled={canceling}>
                {canceling ? 'Canceling…' : 'Yes, cancel'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sub-components ───────────────────────────────────────

function SeverityPill({ severity, count }: { severity: string; count: number }) {
  const styles: Record<string, string> = {
    critical: 'bg-red-600 text-white',
    high: 'bg-red-100 text-red-700',
    medium: 'bg-yellow-100 text-yellow-800',
    low: 'bg-blue-100 text-blue-700',
    info: 'bg-gray-100 text-gray-700',
  };
  return (
    <span className={clsx('chip capitalize', styles[severity] || 'bg-gray-100 text-gray-700')}>
      {severity}: {count}
    </span>
  );
}

function PageRow({ page }: { page: Page }) {
  const statusColors: Record<string, string> = {
    ok: 'text-brand-green',
    error: 'text-red-500',
    skipped: 'text-text-muted',
  };

  return (
    <tr className="hover:bg-surface-muted transition-colors">
      <td className="py-3 pr-4">
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-xs text-text-primary truncate max-w-sm" title={page.url}>
            {page.url}
          </span>
          {page.finalUrl && page.finalUrl !== page.url && (
            <span className="font-mono text-[10px] text-text-muted truncate max-w-sm">
              → {page.finalUrl}
            </span>
          )}
          {page.errorCode && (
            <span className="text-[10px] text-red-500 font-mono">{page.errorCode}</span>
          )}
          {page.extractorErrors && page.extractorErrors.length > 0 && (
            <span className="text-[10px] text-brand-orange font-mono">
              {page.extractorErrors.length} extractor warning(s)
            </span>
          )}
        </div>
      </td>
      <td className="py-3 pr-4">
        {page.statusCode ? (
          <span className={clsx('font-mono text-xs font-medium', page.statusCode >= 400 ? 'text-red-500' : 'text-text-primary')}>
            {page.statusCode}
          </span>
        ) : '—'}
      </td>
      <td className="py-3 pr-4">
        <span className={clsx('text-xs font-semibold capitalize', statusColors[page.status])}>
          {page.status}
        </span>
      </td>
      <td className="py-3 pr-4 text-xs text-text-muted font-mono">
        {page.loadMs != null ? `${page.loadMs}ms` : '—'}
      </td>
      <td className="py-3 text-xs text-text-muted">{page.depth}</td>
    </tr>
  );
}

function StatCard({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="card">
      <p className={clsx('text-2xl font-bold', color)}>{value}</p>
      <p className="text-xs text-text-muted mt-1">{label}</p>
    </div>
  );
}

function BudgetItem({ label, value, used, terminated }: { label: string; value: string | number; used?: number; terminated?: boolean }) {
  return (
    <div className={clsx('rounded-xl p-3 border', terminated ? 'border-brand-orange/40 bg-orange-50' : 'border-border bg-surface-muted')}>
      <p className="text-xs text-text-muted">{label}</p>
      <p className="font-semibold text-text-primary mt-0.5">{value}</p>
      {used !== undefined && <p className="text-xs text-text-muted">{used} used</p>}
    </div>
  );
}

function ScanDetailSkeleton() {
  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div className="skeleton h-5 w-48" />
      <div className="card space-y-3"><div className="skeleton h-6 w-24" /><div className="skeleton h-8 w-72" /></div>
      <div className="grid grid-cols-4 gap-4">{[...Array(4)].map((_, i) => <div key={i} className="skeleton h-28" />)}</div>
      <SkeletonRows count={6} />
    </div>
  );
}

// ── SVG Icons ────────────────────────────────────────────
const ChevronRight = () => (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
);
const StopIcon = () => (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/></svg>
);
