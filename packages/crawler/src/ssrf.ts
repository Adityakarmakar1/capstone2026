import dns from 'dns/promises';
import * as ipaddr from 'ipaddr.js';

/**
 * SSRF Guard — validates URLs and resolved IPs to prevent Server-Side Request Forgery.
 *
 * Checks performed:
 * 1. Only http: and https: schemes allowed
 * 2. No credentials in URL
 * 3. No non-standard host forms (decimal/octal/hex IPs)
 * 4. DNS resolution validates all A/AAAA records against blocked ranges
 * 5. Blocks: loopback, private, link-local, CGNAT, multicast, ULA, cloud metadata
 * 6. Re-validates on every navigation/redirect hop
 */

// ─── Blocked IP ranges ──────────────────────────────────

const BLOCKED_IPV4_RANGES: Array<[string, number]> = [
  ['10.0.0.0', 8],       // Private (Class A)
  ['172.16.0.0', 12],    // Private (Class B)
  ['192.168.0.0', 16],   // Private (Class C)
  ['127.0.0.0', 8],      // Loopback
  ['169.254.0.0', 16],   // Link-local
  ['100.64.0.0', 10],    // CGNAT (Carrier-grade NAT)
  ['224.0.0.0', 4],      // Multicast
  ['0.0.0.0', 8],        // Unspecified / "this" network
  ['240.0.0.0', 4],      // Reserved
];

const BLOCKED_IPV6_RANGES: Array<[string, number]> = [
  ['::1', 128],          // Loopback
  ['fe80::', 10],        // Link-local
  ['fc00::', 7],         // ULA (Unique Local Address)
  ['ff00::', 8],         // Multicast
  ['::', 128],           // Unspecified
];

// Cloud metadata IPs
const CLOUD_METADATA_IPS = [
  '169.254.169.254',     // AWS/GCP/Azure metadata
  'fd00:ec2::254',       // AWS EC2 IPv6 metadata
];

const CLOUD_METADATA_HOSTS = [
  'metadata.google.internal',
  'metadata.internal',
];

// ─── Blocked schemes ────────────────────────────────────

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);
const BLOCKED_NAVIGATION_SCHEMES = new Set([
  'file:', 'ftp:', 'chrome:', 'blob:', 'data:', 'javascript:',
  'chrome-extension:', 'about:', 'view-source:',
]);

// ─── SSRF allowlist for tests ───────────────────────────

let testAllowlist: Set<string> | null = null;

export function setTestAllowlist(hosts: string[]): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('SSRF allowlist can only be set in test environment');
  }
  testAllowlist = new Set(hosts);
}

export function clearTestAllowlist(): void {
  testAllowlist = null;
}

// ─── IP validation ──────────────────────────────────────

function isIPBlocked(ip: string): boolean {
  try {
    const parsed = ipaddr.parse(ip);
    const kind = parsed.kind();

    if (kind === 'ipv4') {
      const ipv4 = parsed as ipaddr.IPv4;

      // Check cloud metadata
      if (CLOUD_METADATA_IPS.includes(ip)) return true;

      // Check blocked ranges
      for (const [range, prefix] of BLOCKED_IPV4_RANGES) {
        if (ipv4.match(ipaddr.parse(range) as ipaddr.IPv4, prefix)) {
          return true;
        }
      }
    } else if (kind === 'ipv6') {
      const ipv6 = parsed as ipaddr.IPv6;

      // Check if it's IPv4-mapped IPv6 (::ffff:x.x.x.x)
      if (ipv6.isIPv4MappedAddress()) {
        const mappedIpv4 = ipv6.toIPv4Address();
        return isIPBlocked(mappedIpv4.toString());
      }

      // Check cloud metadata IPv6
      if (CLOUD_METADATA_IPS.includes(ip)) return true;

      // Check blocked IPv6 ranges
      for (const [range, prefix] of BLOCKED_IPV6_RANGES) {
        if (ipv6.match(ipaddr.parse(range) as ipaddr.IPv6, prefix)) {
          return true;
        }
      }
    }

    return false;
  } catch {
    // If we can't parse the IP, block it
    return true;
  }
}

// ─── URL validation ─────────────────────────────────────

export interface SSRFValidationResult {
  valid: boolean;
  reason?: string;
  resolvedIPs?: string[];
}

/**
 * Validate a URL string for SSRF safety (scheme, credentials, host format).
 * Does NOT perform DNS resolution — use validateURLWithDNS for full check.
 */
export function validateURLFormat(urlString: string): SSRFValidationResult {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return { valid: false, reason: 'Invalid URL format' };
  }

  // Check scheme
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    return { valid: false, reason: `Blocked scheme: ${url.protocol}` };
  }

  // Check for credentials in URL
  if (url.username || url.password) {
    return { valid: false, reason: 'URLs with credentials are not allowed' };
  }

  // Check for cloud metadata hostnames
  // NOTE: url.hostname for IPv6 literals includes brackets: [::1] — strip them.
  const rawHostname = url.hostname.toLowerCase();
  const hostname = rawHostname.startsWith('[') && rawHostname.endsWith(']')
    ? rawHostname.slice(1, -1)
    : rawHostname;

  if (CLOUD_METADATA_HOSTS.includes(hostname)) {
    return { valid: false, reason: `Blocked host: ${hostname}` };
  }

  // Detect non-standard IP forms (decimal, octal, hex)
  if (isNonStandardIPForm(hostname)) {
    return { valid: false, reason: 'Non-standard IP address format detected' };
  }

  // Check if hostname is a raw IP and validate it
  if (ipaddr.isValid(hostname)) {
    if (isTestAllowed(hostname, url.port)) {
      return { valid: true, resolvedIPs: [hostname] };
    }
    if (isIPBlocked(hostname)) {
      return { valid: false, reason: `Blocked IP address: ${hostname}` };
    }
  }

  return { valid: true };
}

/**
 * Full SSRF validation: format check + DNS resolution + IP range check.
 */
export async function validateURLWithDNS(urlString: string): Promise<SSRFValidationResult> {
  const formatResult = validateURLFormat(urlString);
  if (!formatResult.valid) return formatResult;

  const url = new URL(urlString);
  // Strip IPv6 brackets from url.hostname (Node returns [::1] not ::1)
  const rawHostname = url.hostname;
  const hostname = rawHostname.startsWith('[') && rawHostname.endsWith(']')
    ? rawHostname.slice(1, -1)
    : rawHostname;

  // If it's a raw IP, we already checked it in validateURLFormat
  if (ipaddr.isValid(hostname)) {
    return formatResult;
  }

  // Resolve DNS
  try {
    const addresses: string[] = [];

    try {
      const ipv4Records = await dns.resolve4(hostname);
      addresses.push(...ipv4Records);
    } catch { /* no A records */ }

    try {
      const ipv6Records = await dns.resolve6(hostname);
      addresses.push(...ipv6Records);
    } catch { /* no AAAA records */ }

    if (addresses.length === 0) {
      return { valid: false, reason: `DNS resolution failed: no records for ${hostname}` };
    }

    // Check ALL resolved addresses
    for (const ip of addresses) {
      if (isTestAllowed(ip, url.port)) continue;
      if (isIPBlocked(ip)) {
        return {
          valid: false,
          reason: `DNS resolved to blocked IP: ${ip}`,
          resolvedIPs: addresses,
        };
      }
    }

    return { valid: true, resolvedIPs: addresses };
  } catch (err) {
    return { valid: false, reason: `DNS resolution error: ${(err as Error).message}` };
  }
}

/**
 * Validate a navigation URL for the browser (blocks additional schemes).
 */
export function isBlockedNavigationScheme(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    return BLOCKED_NAVIGATION_SCHEMES.has(url.protocol);
  } catch {
    return true; // Block unparseable URLs
  }
}

// ─── Helpers ─────────────────────────────────────────────

function isTestAllowed(ip: string, port: string): boolean {
  if (!testAllowlist) return false;
  const portStr = port || (ip.includes(':') ? '' : '');
  return testAllowlist.has(`${ip}:${portStr}`) || testAllowlist.has(ip);
}

/**
 * Detect non-standard IP forms like:
 * - Decimal: 2130706433 (= 127.0.0.1)
 * - Octal: 0177.0.0.1
 * - Hex: 0x7f.0.0.1
 * - Mixed: 127.0.1 (partial octets)
 */
function isNonStandardIPForm(hostname: string): boolean {
  // Pure decimal integer
  if (/^\d+$/.test(hostname) && hostname.length > 3) {
    return true;
  }

  // Octal notation (leading zeros)
  if (/^0\d+(\.\d+)*$/.test(hostname)) {
    return true;
  }

  // Hex notation
  if (/0x[0-9a-f]/i.test(hostname)) {
    return true;
  }

  // Fewer than 3 dots in an all-numeric host (partial octets)
  const parts = hostname.split('.');
  if (parts.every((p) => /^\d+$/.test(p)) && parts.length < 4 && parts.length > 0) {
    // Could be "127.0.1" style shorthand
    if (parts.length < 4 && parts.length > 1) {
      return true;
    }
  }

  return false;
}
