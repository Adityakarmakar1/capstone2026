import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import clsx from 'clsx';
import { api, type Project } from '../api.ts';
import { StatusChip, SkeletonRows, EmptyState } from '../components/UIKit.tsx';
import { useToast } from '../components/Toast.tsx';

export default function ProjectsPage() {
  const [showCreate, setShowCreate] = useState(false);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['projects'],
    queryFn: () => api.projects.list(),
  });

  const projects = data?.data ?? [];

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8">
      {/* Header */}
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">Projects</h1>
          <p className="text-sm text-text-muted mt-1">Create a project, submit a URL, and start scanning.</p>
        </div>
        <button
          id="create-project-btn"
          className="btn-primary"
          onClick={() => setShowCreate(true)}
        >
          <PlusIcon />
          New Project
        </button>
      </div>

      {/* Grid */}
      {isLoading ? (
        <SkeletonRows count={3} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 [&>div]:h-48" />
      ) : isError ? (
        <div className="card border-red-200 bg-red-50 text-red-700 text-sm">
          Failed to load projects. Make sure the API is running.
        </div>
      ) : projects.length === 0 ? (
        <EmptyState
          icon={<GlobeIcon className="w-16 h-16 opacity-30" />}
          title="No projects yet"
          description="Create your first project to start scanning websites for issues."
          action={
            <button className="btn-primary" onClick={() => setShowCreate(true)}>
              Create your first project
            </button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {projects.map((p) => (
            <ProjectCard key={p.id} project={p} />
          ))}
        </div>
      )}

      {/* Create Dialog */}
      {showCreate && <CreateProjectDialog onClose={() => setShowCreate(false)} />}
    </div>
  );
}

// ── Project Card ─────────────────────────────────────────

function ProjectCard({ project }: { project: Project }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [externalMetrics, setExternalMetrics] = useState(false);
  const { mutate: startScan, isPending } = useMutation({
    mutationFn: () => api.scans.create(project.id, { config: { externalMetrics } }),
    onSuccess: (res) => {
      toast('Scan queued!', 'success');
      qc.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/scans/${res.data.scanId}`);
    },
    onError: (err: any) => toast(err.message || 'Failed to start scan', 'error'),
  });

  return (
    <article
      className={clsx(
        'card-hover flex flex-col gap-4 animate-fade-in group',
        project.lastScanId && 'cursor-pointer'
      )}
      onClick={() => project.lastScanId && navigate(`/scans/${project.lastScanId}`)}
    >
      {/* Top row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <h2 className="font-semibold text-text-primary truncate group-hover:text-brand-pink transition-colors">
            {project.name}
          </h2>
          <p className="text-xs text-text-muted truncate mt-0.5">{project.rootUrl}</p>
        </div>
        {project.lastScanStatus && (
          <StatusChip status={project.lastScanStatus as any} size="sm" />
        )}
      </div>

      {/* Meta */}
      <div className="flex-1" />
      <div className="text-xs text-text-muted">
        {project.lastScanAt
          ? `Last scanned ${formatDistanceToNow(new Date(project.lastScanAt), { addSuffix: true })}`
          : 'Never scanned'}
      </div>

      <label
        className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          type="checkbox"
          checked={externalMetrics}
          onChange={(e) => setExternalMetrics(e.target.checked)}
        />
        Include PageSpeed / CrUX metrics (lab + field)
      </label>

      {/* Action */}
      <div className="grid grid-cols-2 gap-2">
        <button
          className="btn-secondary justify-center"
          onClick={(e) => { e.stopPropagation(); navigate(`/projects/${project.id}/comparisons`); }}
        >
          Before / After
        </button>
        <button
          className="btn-secondary justify-center"
          onClick={(e) => { e.stopPropagation(); navigate(`/projects/${project.id}/repository`); }}
        >
          GitHub Repo
        </button>
      </div>
      <button
        id={`scan-btn-${project.id}`}
        className="btn-primary w-full justify-center"
        disabled={isPending || project.lastScanStatus === 'running' || project.lastScanStatus === 'queued'}
        onClick={(e) => { e.stopPropagation(); startScan(); }}
      >
        {isPending ? (
          <><Spinner /> Starting…</>
        ) : (
          <><ScanIcon className="w-4 h-4" /> New Scan</>
        )}
      </button>
    </article>
  );
}

// ── Create Project Dialog ────────────────────────────────

function CreateProjectDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [rootUrl, setRootUrl] = useState('');
  const [urlError, setUrlError] = useState('');
  const qc = useQueryClient();
  const { toast } = useToast();

  const { mutate, isPending, error } = useMutation({
    mutationFn: () => api.projects.create({ name, rootUrl }),
    onSuccess: () => {
      toast('Project created!', 'success');
      qc.invalidateQueries({ queryKey: ['projects'] });
      onClose();
    },
  });

  const validateUrl = (url: string) => {
    setRootUrl(url);
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setUrlError('Only http and https URLs are allowed');
      } else {
        setUrlError('');
      }
    } catch {
      setUrlError(url ? 'Enter a valid URL (e.g. https://example.com)' : '');
    }
  };

  const canSubmit = name.trim() && rootUrl && !urlError && !isPending;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-fade-in"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="card w-full max-w-md animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <h2 id="dialog-title" className="text-lg font-bold mb-6">Create Project</h2>

        <form
          onSubmit={(e) => { e.preventDefault(); if (canSubmit) mutate(); }}
          className="space-y-4"
        >
          {/* Project name */}
          <div>
            <label htmlFor="proj-name" className="label">Project name</label>
            <input
              id="proj-name"
              type="text"
              className="input"
              placeholder="My Website"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={200}
              autoFocus
            />
          </div>

          {/* Root URL */}
          <div>
            <label htmlFor="proj-url" className="label">Root URL</label>
            <input
              id="proj-url"
              type="url"
              className={clsx('input', urlError && 'ring-2 ring-red-400 border-transparent')}
              placeholder="https://example.com"
              value={rootUrl}
              onChange={(e) => validateUrl(e.target.value)}
              required
            />
            {urlError && <p className="text-xs text-red-500 mt-1" role="alert">{urlError}</p>}
            <p className="text-xs text-text-muted mt-1">
              Private / local addresses are blocked for security.
            </p>
          </div>

          {/* API error */}
          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">
              {(error as any).message || 'Failed to create project'}
            </div>
          )}

          {/* Actions */}
          <div className="flex gap-3 pt-2">
            <button type="button" className="btn-secondary flex-1" onClick={onClose}>
              Cancel
            </button>
            <button
              id="create-project-submit"
              type="submit"
              className="btn-primary flex-1 justify-center"
              disabled={!canSubmit}
            >
              {isPending ? <><Spinner /> Creating…</> : 'Create Project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Icons ────────────────────────────────────────────────

const PlusIcon = () => (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
  </svg>
);

const Spinner = () => (
  <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
  </svg>
);

const ScanIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/>
    <path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>
);

const GlobeIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
  </svg>
);
