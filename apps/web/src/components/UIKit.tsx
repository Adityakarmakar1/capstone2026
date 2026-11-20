import clsx from 'clsx';
import type { Scan } from '../api.ts';

const DOT_ANIMATED = (
  <span className="relative flex h-2 w-2">
    <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 bg-current" />
    <span className="relative inline-flex rounded-full h-2 w-2 bg-current" />
  </span>
);

const DOT_STATIC = <span className="inline-flex rounded-full h-2 w-2 bg-current" />;

interface Props { status: Scan['status']; size?: 'sm' | 'md' }

export function StatusChip({ status, size = 'md' }: Props) {
  const classes: Record<Scan['status'], string> = {
    queued:    'chip-queued',
    running:   'chip-running',
    completed: 'chip-completed',
    failed:    'chip-failed',
    canceled:  'chip-canceled',
  };

  const labels: Record<Scan['status'], string> = {
    queued:    'Queued',
    running:   'Running',
    completed: 'Completed',
    failed:    'Failed',
    canceled:  'Canceled',
  };

  return (
    <span className={clsx(classes[status], size === 'sm' && 'text-[10px] px-2 py-0.5')}>
      {status === 'running' ? DOT_ANIMATED : DOT_STATIC}
      {labels[status]}
    </span>
  );
}

/**
 * ProgressRing — SVG circular progress.
 */
export function ProgressRing({
  value,
  max,
  size = 80,
  strokeWidth = 6,
  color = '#5B9CF2',
}: {
  value: number;
  max: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
}) {
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const pct = max === 0 ? 0 : Math.min(value / max, 1);
  const offset = circ - pct * circ;

  return (
    <svg width={size} height={size} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} stroke="#E8E2DA" strokeWidth={strokeWidth} fill="none" />
      <circle
        className="progress-ring-circle"
        cx={size / 2} cy={size / 2} r={r}
        stroke={color} strokeWidth={strokeWidth}
        fill="none"
        strokeLinecap="round"
        strokeDasharray={`${circ} ${circ}`}
        strokeDashoffset={offset}
      />
    </svg>
  );
}

/**
 * Skeleton loader rows.
 */
export function SkeletonRows({ count = 3, className }: { count?: number; className?: string }) {
  return (
    <div className={clsx('space-y-3', className)}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="skeleton h-12 w-full" />
      ))}
    </div>
  );
}

/**
 * Empty state.
 */
export function EmptyState({ icon, title, description, action }: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center gap-4">
      {icon && <div className="text-text-muted">{icon}</div>}
      <div>
        <h3 className="text-lg font-semibold text-text-primary">{title}</h3>
        {description && <p className="text-sm text-text-muted mt-1 max-w-sm">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/**
 * Copy to clipboard button.
 */
export function CopyButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      onClick={copy}
      className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text-primary transition-colors font-mono"
      title="Copy to clipboard"
    >
      {label || value}
      <CopyIcon copied={copied} />
    </button>
  );
}

function CopyIcon({ copied }: { copied: boolean }) {
  return copied
    ? <svg className="w-3.5 h-3.5 text-brand-green" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
    : <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>;
}

import { useState } from 'react';
