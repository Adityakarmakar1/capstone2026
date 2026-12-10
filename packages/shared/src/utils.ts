import { Severity, Category } from './enums.js';
import crypto from 'crypto';

/**
 * Generate a deterministic fingerprint for a finding.
 * Used for Phase 7 comparisons and dedup across scans.
 *
 * @param ruleId - The rule that produced the finding (e.g., 'seo.meta-description.missing')
 * @param normalizedLocation - The normalized URL or element path
 * @param evidenceKey - A key piece of evidence (e.g., the missing attribute name)
 */
export function generateFingerprint(
  ruleId: string,
  normalizedLocation: string,
  evidenceKey: string
): string {
  const input = `${ruleId}::${normalizedLocation}::${evidenceKey}`;
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
}

/**
 * Format a duration in milliseconds to a human-readable string.
 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/**
 * Create a relative timestamp string.
 */
export function timeAgo(date: Date | string): string {
  const now = Date.now();
  const then = new Date(date).getTime();
  const diff = now - then;

  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}

/**
 * Severity ordering for sorting findings.
 */
export const SEVERITY_ORDER: Record<Severity, number> = {
  [Severity.CRITICAL]: 0,
  [Severity.HIGH]: 1,
  [Severity.MEDIUM]: 2,
  [Severity.LOW]: 3,
  [Severity.INFO]: 4,
};

/**
 * Category display names.
 */
export const CATEGORY_LABELS: Record<Category, string> = {
  [Category.SEO]: 'SEO',
  [Category.ACCESSIBILITY]: 'Accessibility',
  [Category.PERFORMANCE]: 'Performance',
  [Category.SECURITY]: 'Security',
  [Category.UX]: 'UX',
  [Category.CONTENT]: 'Content',
  [Category.ECOMMERCE]: 'E-commerce',
};
