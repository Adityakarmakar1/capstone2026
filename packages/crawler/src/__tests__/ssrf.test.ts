import { describe, it, expect } from 'vitest';
import { validateURLFormat } from '../ssrf.ts';

describe('SSRF Guard — URL format validation', () => {

  // ── Scheme checks ─────────────────────────────────────

  it('allows http URLs', () => {
    expect(validateURLFormat('http://example.com').valid).toBe(true);
  });

  it('allows https URLs', () => {
    expect(validateURLFormat('https://example.com').valid).toBe(true);
  });

  it('blocks ftp scheme', () => {
    const r = validateURLFormat('ftp://example.com');
    expect(r.valid).toBe(false);
    expect(r.reason).toContain('ftp:');
  });

  it('blocks file scheme', () => {
    const r = validateURLFormat('file:///etc/passwd');
    expect(r.valid).toBe(false);
  });

  it('blocks javascript scheme', () => {
    expect(validateURLFormat('javascript:alert(1)').valid).toBe(false);
  });

  it('blocks data URI', () => {
    expect(validateURLFormat('data:text/html,<h1>hi</h1>').valid).toBe(false);
  });

  it('rejects invalid URL', () => {
    expect(validateURLFormat('not-a-url').valid).toBe(false);
  });

  // ── Credentials ───────────────────────────────────────

  it('blocks URLs with credentials (username)', () => {
    const r = validateURLFormat('https://admin@example.com');
    expect(r.valid).toBe(false);
    expect(r.reason).toContain('credentials');
  });

  it('blocks URLs with credentials (password)', () => {
    const r = validateURLFormat('https://admin:pass@example.com');
    expect(r.valid).toBe(false);
  });

  // ── Private IPv4 ──────────────────────────────────────

  it('blocks loopback IPv4 127.0.0.1', () => {
    expect(validateURLFormat('http://127.0.0.1').valid).toBe(false);
  });

  it('blocks loopback IPv4 127.x.x.x', () => {
    expect(validateURLFormat('http://127.1.2.3').valid).toBe(false);
  });

  it('blocks private 10.x.x.x', () => {
    expect(validateURLFormat('http://10.0.0.1').valid).toBe(false);
  });

  it('blocks private 172.16.x.x', () => {
    expect(validateURLFormat('http://172.16.0.1').valid).toBe(false);
  });

  it('blocks private 172.31.x.x', () => {
    expect(validateURLFormat('http://172.31.255.255').valid).toBe(false);
  });

  it('blocks private 192.168.x.x', () => {
    expect(validateURLFormat('http://192.168.1.1').valid).toBe(false);
  });

  it('blocks link-local 169.254.x.x', () => {
    expect(validateURLFormat('http://169.254.1.1').valid).toBe(false);
  });

  it('blocks cloud metadata 169.254.169.254', () => {
    expect(validateURLFormat('http://169.254.169.254').valid).toBe(false);
  });

  it('blocks CGNAT 100.64.x.x', () => {
    expect(validateURLFormat('http://100.64.0.1').valid).toBe(false);
  });

  // ── Private IPv6 ──────────────────────────────────────

  it('blocks IPv6 loopback ::1', () => {
    expect(validateURLFormat('http://[::1]').valid).toBe(false);
  });

  it('blocks IPv6 link-local fe80::1', () => {
    expect(validateURLFormat('http://[fe80::1]').valid).toBe(false);
  });

  it('blocks IPv6 ULA fc00::1', () => {
    expect(validateURLFormat('http://[fc00::1]').valid).toBe(false);
  });

  it('blocks IPv6 ULA fd00::1', () => {
    expect(validateURLFormat('http://[fd00::1]').valid).toBe(false);
  });

  // ── IPv4-mapped IPv6 ─────────────────────────────────

  it('blocks IPv4-mapped IPv6 of loopback (::ffff:127.0.0.1)', () => {
    expect(validateURLFormat('http://[::ffff:127.0.0.1]').valid).toBe(false);
  });

  it('blocks IPv4-mapped IPv6 of private (::ffff:10.0.0.1)', () => {
    expect(validateURLFormat('http://[::ffff:10.0.0.1]').valid).toBe(false);
  });

  // ── Non-standard IP forms ─────────────────────────────

  it('blocks hex IP form 0x7f000001', () => {
    // Decimal: 2130706433 = 127.0.0.1
    expect(validateURLFormat('http://2130706433').valid).toBe(false);
  });

  it('blocks cloud metadata hostname', () => {
    expect(validateURLFormat('http://metadata.google.internal').valid).toBe(false);
  });

  // ── Public IPs (allowed) ─────────────────────────────

  it('allows public IP 1.1.1.1', () => {
    expect(validateURLFormat('http://1.1.1.1').valid).toBe(true);
  });

  it('allows public IP 8.8.8.8', () => {
    expect(validateURLFormat('http://8.8.8.8').valid).toBe(true);
  });

  it('allows public hostname', () => {
    expect(validateURLFormat('https://example.com').valid).toBe(true);
  });

  it('allows hostname with path and query', () => {
    expect(validateURLFormat('https://example.com/path?q=1').valid).toBe(true);
  });
});
