import { QueryStringPolicy } from '@siteiq/shared';

/**
 * URL normalizer and deduplication for crawling.
 *
 * Normalization steps:
 * 1. Resolve against base URL
 * 2. Drop fragments
 * 3. Lowercase scheme and host
 * 4. Strip default ports (:80 for http, :443 for https)
 * 5. Remove trailing-dot hosts
 * 6. Collapse dot-segments
 * 7. Apply query-string policy
 */

// Known tracking parameters to strip in sorted_capped policy
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'utm_id', 'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid',
  'fbclid', 'fb_action_ids', 'fb_action_types', 'fb_source',
  'msclkid', 'twclid', 'li_fat_id',
  '_ga', '_gl', '_ke', 'mc_cid', 'mc_eid',
  'ref', 'referrer', 'source',
  'yclid', 'ymclid',
  'wickedid', 'hsa_cam', 'hsa_grp', 'hsa_mt', 'hsa_src', 'hsa_ad', 'hsa_acc',
  'hsa_net', 'hsa_ver', 'hsa_la', 'hsa_ol', 'hsa_kw',
]);

/**
 * Normalize a URL for dedup and crawl queue purposes.
 */
export function normalizeUrl(
  urlString: string,
  baseUrl?: string,
  policy: QueryStringPolicy = QueryStringPolicy.SORTED_CAPPED,
  maxQueryVariants?: number
): string | null {
  try {
    const url = baseUrl ? new URL(urlString, baseUrl) : new URL(urlString);

    // Only http/https
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }

    // Drop fragment
    url.hash = '';

    // Lowercase scheme + host (URL constructor does scheme, but be explicit)
    // Remove trailing dot from hostname
    let hostname = url.hostname.toLowerCase();
    if (hostname.endsWith('.')) {
      hostname = hostname.slice(0, -1);
    }
    url.hostname = hostname;

    // Strip default ports
    if (
      (url.protocol === 'http:' && url.port === '80') ||
      (url.protocol === 'https:' && url.port === '443')
    ) {
      url.port = '';
    }

    // Apply query-string policy
    applyQueryPolicy(url, policy);

    // Return normalized string
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Check if a URL is same-origin as the target.
 */
export function isSameOrigin(url: string, targetOrigin: string): boolean {
  try {
    const parsed = new URL(url);
    const target = new URL(targetOrigin);
    return parsed.origin === target.origin;
  } catch {
    return false;
  }
}

/**
 * Extract the path from a URL (for query variant tracking).
 */
export function getUrlPath(urlString: string): string {
  try {
    const url = new URL(urlString);
    return `${url.origin}${url.pathname}`;
  } catch {
    return urlString;
  }
}

/**
 * Check if a URL is a navigable link (not mailto:, tel:, javascript:, etc.).
 */
export function isNavigableUrl(href: string): boolean {
  if (!href || href.startsWith('#')) return false;
  const lc = href.toLowerCase().trim();
  const nonNavigable = [
    'mailto:', 'tel:', 'javascript:', 'data:', 'blob:',
    'ftp:', 'file:', 'sms:', 'whatsapp:', 'skype:',
  ];
  return !nonNavigable.some((scheme) => lc.startsWith(scheme));
}

/**
 * Classify a link type for recording purposes.
 */
export function classifyLink(href: string): 'navigable' | 'mailto' | 'tel' | 'javascript' | 'other' {
  const lc = href.toLowerCase().trim();
  if (lc.startsWith('mailto:')) return 'mailto';
  if (lc.startsWith('tel:')) return 'tel';
  if (lc.startsWith('javascript:')) return 'javascript';
  if (isNavigableUrl(href)) return 'navigable';
  return 'other';
}

// ─── Internal helpers ───────────────────────────────────

function applyQueryPolicy(url: URL, policy: QueryStringPolicy): void {
  switch (policy) {
    case QueryStringPolicy.STRIP:
      url.search = '';
      break;

    case QueryStringPolicy.SORTED_CAPPED: {
      const params = new URLSearchParams(url.search);
      // Remove tracking params
      for (const key of TRACKING_PARAMS) {
        params.delete(key);
      }
      // Sort remaining params
      const sorted = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
      url.search = sorted.length > 0
        ? '?' + sorted.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
        : '';
      break;
    }

    case QueryStringPolicy.KEEP:
      // Keep as-is
      break;
  }
}

/**
 * URL dedup tracker for a crawl session.
 * Tracks normalized URLs and query variants per path.
 */
export class UrlDeduplicator {
  private seen = new Set<string>();
  private queryVariantsPerPath = new Map<string, number>();
  private maxQueryVariantsPerPath: number;

  constructor(maxQueryVariantsPerPath: number = 3) {
    this.maxQueryVariantsPerPath = maxQueryVariantsPerPath;
  }

  /**
   * Check if URL should be crawled. Returns the reason for skipping, or null if it should be crawled.
   */
  shouldSkip(normalizedUrl: string): string | null {
    if (this.seen.has(normalizedUrl)) {
      return 'duplicate';
    }

    // Check query variant limit
    const path = getUrlPath(normalizedUrl);
    const url = new URL(normalizedUrl);
    if (url.search) {
      const count = this.queryVariantsPerPath.get(path) || 0;
      if (count >= this.maxQueryVariantsPerPath) {
        return 'query_explosion';
      }
    }

    return null;
  }

  /**
   * Mark a URL as seen.
   */
  markSeen(normalizedUrl: string): void {
    this.seen.add(normalizedUrl);

    const path = getUrlPath(normalizedUrl);
    const url = new URL(normalizedUrl);
    if (url.search) {
      const count = this.queryVariantsPerPath.get(path) || 0;
      this.queryVariantsPerPath.set(path, count + 1);
    }
  }

  /**
   * Mark a redirect target as seen (to avoid re-crawling).
   */
  markRedirectTarget(finalUrl: string): void {
    const normalized = normalizeUrl(finalUrl);
    if (normalized) {
      this.seen.add(normalized);
    }
  }

  get size(): number {
    return this.seen.size;
  }
}
