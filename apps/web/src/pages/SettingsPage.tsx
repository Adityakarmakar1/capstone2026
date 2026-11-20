import { useQuery } from '@tanstack/react-query';
import { api } from '../api.ts';

export default function SettingsPage() {
  const { data: health } = useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    refetchInterval: 30_000,
  });

  const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000';

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-8 py-8 space-y-6 animate-fade-in">
      <div>
        <h1 className="text-2xl font-bold text-text-primary">Settings</h1>
        <p className="text-sm text-text-muted mt-1">System information and configuration.</p>
      </div>

      {/* System Info */}
      <div className="card space-y-4">
        <h2 className="text-sm font-semibold text-text-secondary">System</h2>
        <SettingRow label="API Base URL">
          <code className="font-mono text-xs bg-surface-muted px-2 py-1 rounded-lg">{apiBase}</code>
        </SettingRow>
        <SettingRow label="Scanner Version">
          <span className="font-mono text-xs">{health?.scannerVersion ?? '—'}</span>
        </SettingRow>
        <SettingRow label="API Status">
          <span className={`chip ${health?.status === 'ok' ? 'chip-completed' : 'chip-failed'}`}>
            <span className="relative flex h-2 w-2">
              {health?.status === 'ok' && <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 bg-current" />}
              <span className="relative inline-flex rounded-full h-2 w-2 bg-current" />
            </span>
            {health?.status ?? 'Unknown'}
          </span>
        </SettingRow>
        <SettingRow label="Database">
          <span className={`text-sm font-medium ${health?.db === 'connected' ? 'text-brand-green' : 'text-red-500'}`}>
            {health?.db ?? '—'}
          </span>
        </SettingRow>
        <SettingRow label="Queue">
          <span className="text-sm text-text-muted">{health?.queue ?? '—'}</span>
        </SettingRow>
        <SettingRow label="API Uptime">
          <span className="text-sm text-text-muted">{health ? formatUptime(health.uptime) : '—'}</span>
        </SettingRow>
      </div>

      {/* Scan Defaults */}
      <div className="card space-y-4">
        <h2 className="text-sm font-semibold text-text-secondary">Scan Defaults</h2>
        <p className="text-xs text-text-muted">These defaults apply when no config is specified. Hard limits are enforced server-side.</p>
        <SettingRow label="Max Pages (default)"><code className="font-mono text-xs">25</code></SettingRow>
        <SettingRow label="Max Pages (hard limit)"><code className="font-mono text-xs">100</code></SettingRow>
        <SettingRow label="Navigation Timeout"><code className="font-mono text-xs">20s</code></SettingRow>
        <SettingRow label="Total Timeout"><code className="font-mono text-xs">5 min</code></SettingRow>
        <SettingRow label="Concurrency (default)"><code className="font-mono text-xs">2</code></SettingRow>
        <SettingRow label="Concurrency (hard limit)"><code className="font-mono text-xs">4</code></SettingRow>
        <SettingRow label="Query String Policy"><code className="font-mono text-xs">sorted_capped</code></SettingRow>
      </div>

      {/* Future sections (disabled) */}
      <div className="card opacity-60 pointer-events-none select-none space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-text-secondary">API Keys</h2>
          <span className="chip bg-brand-purple/10 text-brand-purple">Phase 8</span>
        </div>
        <p className="text-sm text-text-muted">API key management and SDK access will be available in Phase 8.</p>
      </div>

      <div className="card opacity-60 pointer-events-none select-none space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-text-secondary">GitHub Integration</h2>
          <span className="chip bg-brand-purple/10 text-brand-purple">Phase 6</span>
        </div>
        <p className="text-sm text-text-muted">Automated scan triggers on pull requests will be available in Phase 6.</p>
      </div>

      {/* Auth info */}
      <div className="card border-brand-yellow/40 bg-yellow-50">
        <h2 className="text-sm font-semibold text-yellow-700 mb-2">Phase 0 Auth</h2>
        <p className="text-xs text-yellow-700">
          Currently using a single seeded dev user (<code className="font-mono">DEV_USER_EMAIL</code>). Real auth (sessions/OIDC) plugs in via a single <code className="font-mono">requireUser</code> hook in Phase 5+.
        </p>
      </div>
    </div>
  );
}

function SettingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-border last:border-0">
      <span className="text-sm text-text-secondary">{label}</span>
      {children}
    </div>
  );
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

import React from 'react';
