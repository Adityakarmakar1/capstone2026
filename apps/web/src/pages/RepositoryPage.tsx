import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type RepoAnalysis, type RepoCheck } from '../api.ts';
import { useToast } from '../components/Toast.tsx';

/**
 * Phase 6 — GitHub developer agent.
 * Connect a repo (public needs no token), run read-only analysis, review
 * deterministic checks + candidate source mapping, download patch
 * proposals. SiteIQ never commits or opens PRs.
 */
export default function RepositoryPage() {
  const { projectId = '' } = useParams();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [repository, setRepository] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(null);

  const repoQuery = useQuery({
    queryKey: ['repository', projectId],
    queryFn: () => api.repository.get(projectId),
  });
  const repo = repoQuery.data?.data ?? null;

  const analysesQuery = useQuery({
    queryKey: ['repo-analyses', projectId],
    queryFn: () => api.repository.analyses(projectId),
    enabled: Boolean(repo),
  });
  const analyses = analysesQuery.data?.data ?? [];
  const activeId = selectedAnalysisId ?? analyses[0]?.id ?? null;

  const analysisQuery = useQuery({
    queryKey: ['repo-analysis', projectId, activeId],
    queryFn: () => api.repository.analysis(projectId, activeId!),
    enabled: Boolean(activeId),
  });
  const analysis = analysisQuery.data?.data ?? null;

  const connect = useMutation({
    mutationFn: () =>
      api.repository.connect(projectId, {
        repository: repository.trim(),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(token.trim() ? { token: token.trim() } : {}),
      }),
    onSuccess: () => {
      toast('Repository connected', 'success');
      setToken('');
      qc.invalidateQueries({ queryKey: ['repository', projectId] });
      qc.invalidateQueries({ queryKey: ['repo-analyses', projectId] });
    },
    onError: (err: any) => toast(err.message || 'Failed to connect repository', 'error'),
  });

  const disconnect = useMutation({
    mutationFn: () => api.repository.disconnect(projectId),
    onSuccess: () => {
      toast('Repository disconnected', 'success');
      setSelectedAnalysisId(null);
      qc.invalidateQueries({ queryKey: ['repository', projectId] });
      qc.invalidateQueries({ queryKey: ['repo-analyses', projectId] });
    },
    onError: (err: any) => toast(err.message || 'Failed to disconnect', 'error'),
  });

  const analyze = useMutation({
    mutationFn: () => api.repository.analyze(projectId),
    onSuccess: (res) => {
      toast('Repository analyzed', 'success');
      setSelectedAnalysisId(res.data.id);
      qc.invalidateQueries({ queryKey: ['repository', projectId] });
      qc.invalidateQueries({ queryKey: ['repo-analyses', projectId] });
      qc.setQueryData(['repo-analysis', projectId, res.data.id], res);
    },
    onError: (err: any) => toast(err.message || 'Analysis failed', 'error'),
  });

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-6">
      <div>
        <Link to="/projects" className="text-sm text-text-muted hover:underline">← Projects</Link>
        <h1 className="text-2xl font-bold text-text-primary mt-2">GitHub Repository</h1>
        <p className="text-sm text-text-muted mt-1">
          Read-only repository assessment with deterministic checks and downloadable patch
          proposals. SiteIQ never executes repository code, commits, or opens pull requests.
        </p>
      </div>

      {repoQuery.isLoading ? (
        <div className="card text-sm text-text-muted">Loading…</div>
      ) : !repo ? (
        <form
          className="card space-y-4"
          onSubmit={(e) => { e.preventDefault(); if (repository.trim()) connect.mutate(); }}
        >
          <h2 className="font-semibold text-text-primary">Connect a repository</h2>
          <div>
            <label htmlFor="repo-input" className="label">Repository</label>
            <input
              id="repo-input"
              className="input"
              placeholder="owner/name or https://github.com/owner/name"
              value={repository}
              onChange={(e) => setRepository(e.target.value)}
              required
            />
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="repo-branch" className="label">Branch (optional)</label>
              <input
                id="repo-branch"
                className="input"
                placeholder="Default branch"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="repo-token" className="label">GitHub token (optional)</label>
              <input
                id="repo-token"
                type="password"
                className="input"
                placeholder="Only for private repos / higher rate limits"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
              />
              <p className="text-xs text-text-muted mt-1">
                Public repositories need no token. A token is stored encrypted on the server
                and is never shown again.
                {repoQuery.data && !repoQuery.data.tokenEncryptionConfigured
                  ? ' Token storage is not configured on this server yet (set SITEIQ_GITHUB_TOKEN_SECRET).'
                  : ''}
              </p>
            </div>
          </div>
          <button type="submit" className="btn-primary" disabled={connect.isPending || !repository.trim()}>
            {connect.isPending ? 'Connecting…' : 'Connect repository'}
          </button>
        </form>
      ) : (
        <>
          <div className="card flex flex-wrap items-center gap-4">
            <div className="flex-1 min-w-0">
              <a href={repo.htmlUrl} target="_blank" rel="noreferrer" className="font-semibold text-text-primary hover:underline">
                {repo.owner}/{repo.repo}
              </a>
              <p className="text-xs text-text-muted mt-0.5">
                Branch {repo.branch} · {repo.visibility}
                {repo.hasToken ? ' · token stored (encrypted)' : ' · no token (public access)'}
                {repo.lastAnalyzedAt
                  ? ` · last analyzed ${new Date(repo.lastAnalyzedAt).toLocaleString()}`
                  : ' · never analyzed'}
              </p>
            </div>
            <button className="btn-primary" onClick={() => analyze.mutate()} disabled={analyze.isPending}>
              {analyze.isPending ? 'Analyzing…' : 'Analyze repository'}
            </button>
            <button
              className="btn-secondary"
              onClick={() => disconnect.mutate()}
              disabled={disconnect.isPending}
            >
              Disconnect
            </button>
          </div>

          {analyses.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {analyses.map((a) => (
                <button
                  key={a.id}
                  className={clsx('btn-secondary text-xs', a.id === activeId && 'ring-2 ring-brand-pink')}
                  onClick={() => setSelectedAnalysisId(a.id)}
                >
                  {new Date(a.createdAt).toLocaleString()} · {a.branch}
                  {a.commitSha ? ` · ${a.commitSha.slice(0, 7)}` : ''}
                </button>
              ))}
            </div>
          )}

          {analysis ? (
            <AnalysisDetail projectId={projectId} analysis={analysis} />
          ) : (
            <div className="card text-sm text-text-muted">
              No analysis yet. Run “Analyze repository” to check README, license, CI, lockfiles,
              committed secrets, tests, .gitignore, security policy, and branch protection —
              and to map your latest website findings to candidate source files.
            </div>
          )}
        </>
      )}
    </div>
  );
}

function AnalysisDetail({ projectId, analysis }: { projectId: string; analysis: RepoAnalysis }) {
  const { toast } = useToast();
  const s = analysis.summary;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Stat label="Files" value={s.files ?? '—'} />
        <Stat label="Checks passed" value={s.checksPass ?? '—'} />
        <Stat label="Warnings" value={s.checksWarn ?? '—'} />
        <Stat label="Failed" value={s.checksFail ?? '—'} />
        <Stat label="Proposals" value={s.proposals ?? '—'} />
      </div>

      <section className="card space-y-3">
        <h2 className="font-semibold text-text-primary">Repository checks</h2>
        {(analysis.checks ?? []).map((c) => (
          <CheckRow key={c.id} check={c} />
        ))}
      </section>

      {(analysis.findingMappings?.length ?? 0) > 0 && (
        <section className="card space-y-3">
          <h2 className="font-semibold text-text-primary">Website findings → candidate source files</h2>
          <p className="text-xs text-text-muted">
            Candidates inferred from file paths only — not proof of where a finding originates.
          </p>
          {analysis.findingMappings!.map((m) => (
            <div key={`${m.ruleId}-${m.findingId ?? ''}`} className="border border-border rounded-xl p-3">
              <p className="text-sm font-medium text-text-primary">
                {m.title} <span className="text-text-muted">({m.ruleId} · {m.severity})</span>
              </p>
              {m.candidates.length ? (
                <ul className="mt-1 space-y-1">
                  {m.candidates.map((c) => (
                    <li key={c.path} className="text-xs text-text-secondary">
                      <code>{c.path}</code> — {c.confidence} confidence · {c.reason}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-text-muted mt-1">{m.note}</p>
              )}
            </div>
          ))}
        </section>
      )}

      {(analysis.proposals?.length ?? 0) > 0 && (
        <section className="card space-y-4">
          <h2 className="font-semibold text-text-primary">Patch proposals</h2>
          <p className="text-xs text-text-muted">
            Review each diff, download the .patch, and apply it yourself
            (<code>git apply siteiq-….patch</code>). SiteIQ does not commit or open PRs.
          </p>
          {analysis.proposals!.map((p) => (
            <div key={p.id} className="border border-border rounded-xl p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <p className="font-medium text-text-primary flex-1">{p.title}</p>
                <button
                  className="btn-secondary text-xs"
                  onClick={() =>
                    api.repository
                      .downloadProposal(projectId, analysis.id, p.id)
                      .catch((err) => toast(err.message, 'error'))
                  }
                >
                  Download .patch
                </button>
              </div>
              <p className="text-sm text-text-secondary">{p.description}</p>
              <p className="text-xs text-text-muted">
                Addresses: {p.addresses.join(', ')} · Files: {p.files.join(', ')}
              </p>
              {p.warnings.map((w) => (
                <p key={w} className="text-xs text-amber-600">⚠ {w}</p>
              ))}
              <pre className="text-xs overflow-x-auto bg-surface-muted rounded-lg p-3 max-h-80 overflow-y-auto">
                {p.diff}
              </pre>
            </div>
          ))}
        </section>
      )}

      <section className="card space-y-2">
        <h2 className="font-semibold text-text-primary">Scope</h2>
        <p className="text-xs text-text-muted">
          Branch {analysis.scope.branch}
          {analysis.commitSha ? ` @ ${analysis.commitSha.slice(0, 7)}` : ''} ·{' '}
          {analysis.scope.treeEntries ?? 0} tree entries
          {analysis.scope.treeTruncated ? ' (truncated by GitHub — coverage partial)' : ''} · files
          read: {(analysis.scope.filesRead ?? []).join(', ') || 'none'}
          {analysis.scope.rateLimit?.remaining != null
            ? ` · GitHub rate limit remaining: ${analysis.scope.rateLimit.remaining}`
            : ''}
        </p>
        {(analysis.scope.checksNotRun ?? []).map((c) => (
          <p key={c.check} className="text-xs text-text-secondary">
            <strong>Not run — {c.check}:</strong> {c.reason}
          </p>
        ))}
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="card text-center">
      <p className="text-2xl font-bold text-text-primary">{value}</p>
      <p className="text-xs text-text-muted mt-1">{label}</p>
    </div>
  );
}

function CheckRow({ check }: { check: RepoCheck }) {
  const badge =
    check.status === 'pass'
      ? 'bg-emerald-100 text-emerald-700'
      : check.status === 'warn'
        ? 'bg-amber-100 text-amber-700'
        : check.status === 'fail'
          ? 'bg-red-100 text-red-700'
          : 'bg-slate-100 text-slate-600';
  return (
    <div className="border border-border rounded-xl p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={clsx('text-[10px] font-semibold px-2 py-0.5 rounded-full uppercase', badge)}>
          {check.status}
        </span>
        <p className="text-sm font-medium text-text-primary">{check.title}</p>
        <span className="text-xs text-text-muted">
          {check.id} · {check.severity} · {check.confidenceClass.replace(/_/g, ' ')}
        </span>
      </div>
      <p className="text-sm text-text-secondary mt-1">{check.description}</p>
      {check.evidence.paths.length > 0 && (
        <p className="text-xs text-text-muted mt-1">
          Evidence: {check.evidence.paths.map((p) => <code key={p} className="mr-2">{p}</code>)}
        </p>
      )}
      {check.status !== 'pass' && (
        <p className="text-xs text-text-muted mt-1">Fix: {check.remediation}</p>
      )}
    </div>
  );
}
