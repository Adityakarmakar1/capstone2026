import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApiKeyInfo } from '../api.ts';

export default function ApiKeysPage() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [projectId, setProjectId] = useState('');
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const keys = useQuery({ queryKey: ['api-keys'], queryFn: api.apiKeys.list });
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects.list });

  const create = useMutation({
    mutationFn: () =>
      api.apiKeys.create({
        name: name.trim(),
        scopes: scope === 'write' ? ['read', 'write'] : ['read'],
        projectId: projectId || null,
      }),
    onSuccess: (res) => {
      setCreatedKey(res.data.key);
      setCopied(false);
      setName('');
      queryClient.invalidateQueries({ queryKey: ['api-keys'] });
    },
    onError: (err: any) => setError(err?.message || 'Failed to create API key'),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.apiKeys.revoke(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['api-keys'] }),
    onError: (err: any) => setError(err?.message || 'Failed to revoke API key'),
  });

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-8 py-8 space-y-6 animate-fade-in">
      <div>
        <h1 className="text-2xl font-bold text-text-primary">API Keys</h1>
        <p className="text-sm text-text-muted mt-1">
          Programmatic access for CI and scripts. Send as <code className="font-mono text-xs">X-API-Key</code> header.
          Raw keys are shown once and stored only as hashes.
        </p>
      </div>

      {createdKey && (
        <div className="card border-brand-yellow/40 bg-yellow-50 space-y-3">
          <h2 className="text-sm font-semibold text-yellow-700">Copy your new key now — it won't be shown again</h2>
          <code className="block font-mono text-xs break-all bg-white px-3 py-2 rounded-lg">{createdKey}</code>
          <div className="flex gap-2">
            <button
              className="btn-secondary"
              onClick={async () => { await navigator.clipboard.writeText(createdKey); setCopied(true); }}
            >
              {copied ? 'Copied' : 'Copy key'}
            </button>
            <button className="btn-ghost" onClick={() => setCreatedKey(null)}>Done</button>
          </div>
        </div>
      )}

      <form
        className="card space-y-4"
        onSubmit={(e) => { e.preventDefault(); setError(null); if (name.trim()) create.mutate(); }}
      >
        <h2 className="text-sm font-semibold text-text-secondary">Create key</h2>
        <div>
          <label htmlFor="key-name" className="text-sm font-medium text-text-secondary">Name</label>
          <input id="key-name" className="input w-full mt-1" value={name} maxLength={100}
            onChange={(e) => setName(e.target.value)} placeholder="e.g. CI pipeline" required />
        </div>
        <div className="grid md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="key-scope" className="text-sm font-medium text-text-secondary">Scope</label>
            <select id="key-scope" className="input w-full mt-1" value={scope}
              onChange={(e) => setScope(e.target.value as 'read' | 'write')}>
              <option value="read">Read only</option>
              <option value="write">Read + write (can start scans)</option>
            </select>
          </div>
          <div>
            <label htmlFor="key-project" className="text-sm font-medium text-text-secondary">Project restriction</label>
            <select id="key-project" className="input w-full mt-1" value={projectId}
              onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All my projects</option>
              {(projects.data?.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <button type="submit" className="btn-primary" disabled={create.isPending || !name.trim()}>
          {create.isPending ? 'Creating…' : 'Create API key'}
        </button>
      </form>

      <div className="card space-y-3">
        <h2 className="text-sm font-semibold text-text-secondary">Your keys</h2>
        {keys.isLoading && <p className="text-sm text-text-muted">Loading…</p>}
        {keys.data?.data.length === 0 && <p className="text-sm text-text-muted">No API keys yet.</p>}
        {(keys.data?.data ?? []).map((key: ApiKeyInfo) => (
          <div key={key.id} className="flex items-center justify-between gap-3 py-2 border-b border-border last:border-0">
            <div className="min-w-0">
              <p className="text-sm font-medium text-text-primary truncate">{key.name}</p>
              <p className="text-xs text-text-muted font-mono">
                {key.prefix}… · {key.scopes.join('+')}
                {key.projectId ? ' · one project' : ''}
                {key.lastUsedAt ? ` · last used ${new Date(key.lastUsedAt).toLocaleString()}` : ' · never used'}
                {key.revokedAt ? ' · revoked' : ''}
              </p>
            </div>
            {!key.revokedAt && (
              <button className="btn-danger" disabled={revoke.isPending} onClick={() => revoke.mutate(key.id)}>
                Revoke
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
