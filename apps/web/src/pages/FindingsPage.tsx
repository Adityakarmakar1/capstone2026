import { useState } from 'react';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type Finding } from '../api.ts';
import { EmptyState, ProgressRing, SkeletonRows } from '../components/UIKit.tsx';
import { useToast } from '../components/Toast.tsx';

const CATEGORIES = [
  { id: '',              label: 'All Categories' },
  { id: 'seo',           label: 'SEO' },
  { id: 'security',      label: 'Security' },
  { id: 'performance',   label: 'Performance' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'ux',            label: 'UX' },
  { id: 'content',       label: 'Content' },
  { id: 'ecommerce',     label: 'E-commerce' },
];

const SEVERITY_BADGE: Record<string, string> = {
  critical: 'bg-red-600 text-white',
  high:     'bg-red-100 text-red-700',
  medium:   'bg-yellow-100 text-yellow-800',
  low:      'bg-blue-100 text-blue-700',
  info:     'bg-gray-100 text-gray-700',
};

const CATEGORY_BADGE: Record<string, string> = {
  seo:           'bg-brand-blue/10 text-brand-blue',
  security:      'bg-brand-pink/10 text-brand-pink',
  performance:   'bg-brand-yellow/15 text-yellow-800',
  accessibility: 'bg-brand-green/15 text-brand-green',
  ux:            'bg-brand-purple/10 text-brand-purple',
  content:       'bg-teal-100 text-teal-800',
  ecommerce:     'bg-brand-orange/10 text-brand-orange',
};


function AiExplainSection({ findingId }: { findingId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({
    queryKey: ['finding-explanation', findingId],
    queryFn: () => api.ai.explanation(findingId),
  });
  const { mutate: explain, isPending, error } = useMutation({
    mutationFn: (forceRefresh: boolean) => api.ai.explain(findingId, forceRefresh),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finding-explanation', findingId] }),
    onError: (err: any) => toast(err.message || 'AI explanation failed', 'error'),
  });

  const run = data?.data;
  const ai = data?.ai;

  return (
    <div className="rounded-xl border border-border p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          AI Explanation
        </h3>
        {ai?.configured && (
          <button
            className="btn-secondary !py-1.5 !px-3 text-xs"
            disabled={isPending}
            onClick={() => explain(!!run)}
          >
            {isPending ? 'Explaining…' : run ? 'Regenerate' : 'Explain with AI'}
          </button>
        )}
      </div>

      {isLoading ? (
        <p className="text-xs text-text-muted">Checking AI status…</p>
      ) : ai && !ai.configured ? (
        <p className="text-sm text-text-secondary">
          AI explanations are <strong>not configured</strong> yet. Create a separate free Groq
          API key for SiteIQ, set <code className="font-mono text-xs">SITEIQ_AI_API_KEY</code> in
          the API <code className="font-mono text-xs">.env</code>, and restart the API.
        </p>
      ) : run?.explanation ? (
        <div className="space-y-3 text-sm text-text-primary">
          <p>{run.explanation.summary}</p>
          <div>
            <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wide">Why it matters</h4>
            <p className="text-text-secondary">{run.explanation.whyItMatters}</p>
          </div>
          <div>
            <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wide">How to fix</h4>
            <ol className="list-decimal ml-5 space-y-1 text-text-secondary">
              {run.explanation.howToFix.map((step, i) => <li key={i}>{step}</li>)}
            </ol>
          </div>
          {run.explanation.caveats.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wide">Caveats</h4>
              <ul className="list-disc ml-5 space-y-1 text-text-secondary">
                {run.explanation.caveats.map((c, i) => <li key={i}>{c}</li>)}
              </ul>
            </div>
          )}
          <p className="text-[11px] text-text-muted">
            AI-generated from stored evidence ({run.explanation.evidenceRefs.join(', ')}) by{' '}
            {run.provider} · {run.model}
            {run.generatedAt ? ` · ${new Date(run.generatedAt).toLocaleString()}` : ''}
            {run.cached ? ' · cached' : ''}. Rules establish the facts; AI only explains them.
          </p>
        </div>
      ) : (
        <p className="text-sm text-text-secondary">
          {error
            ? 'The last AI request failed — see the error message and try again.'
            : 'No AI explanation yet. Generate one from this finding’s stored evidence.'}
        </p>
      )}
    </div>
  );
}

export default function FindingsPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [category, setCategory] = useState(searchParams.get('category') || '');
  const [severity, setSeverity] = useState('');
  const [status, setStatus]     = useState('open');
  const [search, setSearch]     = useState('');
  const [page, setPage]         = useState(1);
  const [selected, setSelected] = useState<Finding | null>(null);
  const [ignoreNote, setIgnoreNote] = useState('');

  const { data, isLoading, isError } = useQuery({
    queryKey: ['scan-findings', id, category, severity, status, search, page],
    queryFn: () =>
      api.scans.findings(id!, {
        category: category || undefined,
        severity: severity || undefined,
        status: status === 'all' ? undefined : status,
        search: search || undefined,
        page,
        limit: 50,
      }),
    enabled: !!id,
  });

  const { mutate: reanalyze, isPending: reanalyzing } = useMutation({
    mutationFn: () => api.scans.analyze(id!),
    onSuccess: () => {
      toast('Re-analysis queued (using stored observations)', 'success');
      qc.invalidateQueries({ queryKey: ['scan-findings', id] });
      qc.invalidateQueries({ queryKey: ['scan', id] });
    },
    onError: (err: any) => toast(err.message || 'Re-analyze failed', 'error'),
  });

  const { mutate: updateFinding, isPending: updating } = useMutation({
    mutationFn: (vars: { findingId: string; status: 'open' | 'fixed' | 'ignored'; ignoreReason?: string }) =>
      api.findings.update(vars.findingId, { status: vars.status, ignoreReason: vars.ignoreReason }),
    onSuccess: (res) => {
      toast(`Marked as ${res.data.status}`, 'success');
      setSelected(res.data);
      setIgnoreNote('');
      qc.invalidateQueries({ queryKey: ['scan-findings', id] });
      qc.invalidateQueries({ queryKey: ['scan', id] });
    },
    onError: (err: any) => toast(err.message || 'Update failed', 'error'),
  });

  const findings = data?.data ?? [];
  const summary = data?.summary;
  const scores = summary?.scores;

  const selectCategory = (cat: string) => {
    setCategory(cat);
    setPage(1);
    const next = new URLSearchParams(searchParams);
    if (cat) next.set('category', cat);
    else next.delete('category');
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-6 animate-fade-in">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-text-muted">
        <Link to="/projects" className="hover:text-text-primary transition-colors">Projects</Link>
        <span>/</span>
        <Link to={`/scans/${id}`} className="hover:text-text-primary transition-colors">Scan Detail</Link>
        <span>/</span>
        <span className="text-text-primary font-medium">Findings</span>
      </nav>

      {/* Header + Overall Score */}
      <div className="card flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          {scores && (
            <div className="relative flex items-center justify-center shrink-0">
              <ProgressRing
                value={scores.overall}
                max={100}
                size={68}
                strokeWidth={6}
                color={scores.overall >= 85 ? '#3DBE94' : scores.overall >= 60 ? '#F5B800' : '#EF4444'}
              />
              <span className="absolute text-base font-bold text-text-primary">{scores.overall}</span>
            </div>
          )}
          <div>
            <h1 className="text-2xl font-bold text-text-primary">Findings</h1>
            <p className="text-sm text-text-muted mt-0.5">
              Aggregated across stored page observations (no re-crawl required).
              {summary?.analyzerVersion ? ` Analyzer v${summary.analyzerVersion}.` : ''}
            </p>
          </div>
        </div>

        <button
          id="findings-reanalyze-btn"
          className="btn-secondary"
          disabled={reanalyzing}
          onClick={() => reanalyze()}
        >
          {reanalyzing ? 'Queuing…' : 'Re-analyze'}
        </button>
      </div>

      {/* Category pills */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter findings by category">
        {CATEGORIES.map((cat) => {
          const count = cat.id
            ? summary?.countsByCategory?.[cat.id] ?? 0
            : summary?.countsByStatus?.open ?? 0;
          const active = category === cat.id;
          return (
            <button
              key={cat.id || 'all'}
              role="tab"
              aria-selected={active}
              onClick={() => selectCategory(cat.id)}
              className={clsx(
                'px-3.5 py-2 rounded-xl text-sm font-medium border transition-all',
                active
                  ? 'bg-brand-pink text-white border-brand-pink'
                  : 'bg-white text-text-secondary border-border hover:bg-surface-muted'
              )}
            >
              {cat.label}
              <span className={clsx('ml-2 text-xs px-1.5 py-0.5 rounded-full', active ? 'bg-white/20 text-white' : 'bg-surface-muted text-text-muted')}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="card !p-4 flex flex-wrap items-center gap-3">
        <input
          id="findings-search"
          type="search"
          className="input flex-1 min-w-[200px]"
          placeholder="Search rule, title, or description…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          aria-label="Search findings"
        />

        <select
          id="findings-severity"
          className="input !w-40"
          value={severity}
          onChange={(e) => { setSeverity(e.target.value); setPage(1); }}
          aria-label="Filter by severity"
        >
          <option value="">All severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
          <option value="info">Info</option>
        </select>

        <select
          id="findings-status"
          className="input !w-40"
          value={status}
          onChange={(e) => { setStatus(e.target.value); setPage(1); }}
          aria-label="Filter by status"
        >
          <option value="open">Open ({summary?.countsByStatus?.open ?? 0})</option>
          <option value="fixed">Fixed ({summary?.countsByStatus?.fixed ?? 0})</option>
          <option value="ignored">Ignored ({summary?.countsByStatus?.ignored ?? 0})</option>
          <option value="all">All statuses</option>
        </select>
      </div>

      {/* Findings list */}
      {isLoading ? (
        <SkeletonRows count={5} />
      ) : isError ? (
        <div className="card border-red-200 bg-red-50 text-red-700 text-sm">
          Failed to load findings.
        </div>
      ) : findings.length === 0 ? (
        <div className="card">
          <EmptyState
            title="No matching findings"
            description={
              summary?.analysisStatus === 'pending' || summary?.analysisStatus === 'running'
                ? 'Analysis is still running against stored observations…'
                : 'No findings match the current filters.'
            }
          />
        </div>
      ) : (
        <div className="space-y-3">
          {findings.map((f) => (
            <div
              key={f.id}
              onClick={() => setSelected(f)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(f); } }}
              className="card-hover cursor-pointer !p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={clsx('chip capitalize', SEVERITY_BADGE[f.severity])}>{f.severity}</span>
                  <span className={clsx('chip uppercase text-[10px]', CATEGORY_BADGE[f.category])}>{f.category}</span>
                  <code className="text-[11px] font-mono text-text-muted bg-surface-muted px-2 py-0.5 rounded">{f.ruleId}</code>
                  {f.confidenceClass && (
                    <span className="chip bg-gray-100 text-gray-600 text-[10px]">{f.confidenceClass.replace(/_/g, ' ')}</span>
                  )}
                  {f.status !== 'open' && (
                    <span className="chip bg-gray-100 text-gray-600 capitalize">{f.status}</span>
                  )}
                </div>
                <h2 className="font-semibold text-text-primary">{f.title}</h2>
                <p className="text-sm text-text-secondary line-clamp-2">{f.description}</p>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="text-right">
                  <p className="text-sm font-bold text-text-primary">{f.affectedCount}</p>
                  <p className="text-[11px] text-text-muted">{f.affectedCount === 1 ? 'page' : 'pages'}</p>
                </div>
                <span className="btn-secondary !py-1.5 !px-3 text-xs">Inspect →</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {data?.pagination && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-text-muted">
          <span>{data.pagination.total} findings</span>
          <div className="flex gap-2">
            <button className="btn-secondary !py-1 !px-3" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Prev</button>
            <span className="px-3 py-1">{page} / {data.pagination.totalPages}</span>
            <button className="btn-secondary !py-1 !px-3" disabled={page >= data.pagination.totalPages} onClick={() => setPage((p) => p + 1)}>Next →</button>
          </div>
        </div>
      )}

      {/* ── Finding Detail Drawer ── */}
      {selected && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="drawer-title"
          className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-sm animate-fade-in"
          onClick={(e) => e.target === e.currentTarget && setSelected(null)}
        >
          <div
            className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 shadow-2xl space-y-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={clsx('chip capitalize', SEVERITY_BADGE[selected.severity])}>{selected.severity}</span>
                  <span className={clsx('chip uppercase text-[10px]', CATEGORY_BADGE[selected.category])}>{selected.category}</span>
                  <code className="text-xs font-mono text-text-muted">{selected.ruleId}</code>
                </div>
                <h2 id="drawer-title" className="text-xl font-bold text-text-primary">{selected.title}</h2>
              </div>
              <button className="btn-ghost !px-2.5 !py-1.5" onClick={() => setSelected(null)} aria-label="Close drawer">✕</button>
            </div>

            <p className="text-sm text-text-secondary">{selected.description}</p>

            {(selected.confidenceClass || selected.owasp) && (
              <div className="flex items-center gap-2 flex-wrap text-xs text-text-muted">
                {selected.confidenceClass && (
                  <span className="chip bg-gray-100 text-gray-700">
                    Confidence: {selected.confidenceClass.replace(/_/g, ' ')} ({Math.round(selected.confidence * 100)}%)
                  </span>
                )}
                {selected.owasp?.wstg?.map((ref) => (
                  <span key={ref} className="chip bg-brand-purple/10 text-brand-purple">OWASP {ref}</span>
                ))}
                {selected.owasp?.asvs?.map((ref) => (
                  <span key={ref} className="chip bg-brand-blue/10 text-brand-blue">OWASP {ref}</span>
                ))}
              </div>
            )}

            {/* Evidence */}
            <div className="rounded-xl border border-border bg-surface-muted p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">Evidence</h3>
              {selected.evidence?.selector && (
                <p className="text-xs font-mono text-text-primary">
                  Selector: <span className="bg-white px-1.5 py-0.5 rounded border border-border">{selected.evidence.selector}</span>
                </p>
              )}
              {selected.evidence?.excerpt && (
                <pre className="text-xs font-mono bg-white border border-border rounded-lg p-3 overflow-x-auto text-text-primary whitespace-pre-wrap">
                  {selected.evidence.excerpt}
                </pre>
              )}
            </div>

            {/* Remediation */}
            <div className="rounded-xl border border-border p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">How to Fix</h3>
                {selected.fix?.docsUrl && (
                  <a
                    href={selected.fix.docsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-medium text-brand-pink hover:underline"
                  >
                    Docs ↗
                  </a>
                )}
              </div>
              <p className="text-sm text-text-primary">{selected.fix?.summary}</p>
              {selected.fix?.codeExample && (
                <pre className="text-xs font-mono bg-gray-900 text-gray-100 rounded-lg p-3 overflow-x-auto">
                  {selected.fix.codeExample}
                </pre>
              )}
            </div>

            <AiExplainSection findingId={selected.id} />

            {/* Affected Pages */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                Affected Pages ({selected.affectedCount})
              </h3>
              {selected.affectedPages?.length ? (
                <ul className="divide-y divide-border rounded-xl border border-border max-h-56 overflow-y-auto">
                  {selected.affectedPages.map((p, idx) => (
                    <li key={`${p.pageId}-${idx}`} className="px-3 py-2 text-xs font-mono text-text-primary truncate">
                      {p.url}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-text-muted">Site-wide observation finding.</p>
              )}
            </div>

            {/* Actions */}
            <div className="border-t border-border pt-4 space-y-3">
              {selected.status === 'open' ? (
                <>
                  <input
                    type="text"
                    className="input text-xs"
                    placeholder="Optional ignore reason (e.g. accepted risk on staging)…"
                    value={ignoreNote}
                    onChange={(e) => setIgnoreNote(e.target.value)}
                  />
                  <div className="flex gap-2">
                    <button
                      className="btn-secondary flex-1 justify-center"
                      disabled={updating}
                      onClick={() => updateFinding({ findingId: selected.id, status: 'ignored', ignoreReason: ignoreNote || undefined })}
                    >
                      Ignore
                    </button>
                    <button
                      className="btn-primary flex-1 justify-center"
                      disabled={updating}
                      onClick={() => updateFinding({ findingId: selected.id, status: 'fixed' })}
                    >
                      Mark Fixed
                    </button>
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-text-muted">
                    Status: <strong className="capitalize text-text-primary">{selected.status}</strong>
                    {selected.ignoreReason ? ` — "${selected.ignoreReason}"` : ''}
                  </span>
                  <button
                    className="btn-secondary"
                    disabled={updating}
                    onClick={() => updateFinding({ findingId: selected.id, status: 'open' })}
                  >
                    Reopen
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
