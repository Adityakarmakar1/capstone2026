import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const manifest = JSON.parse(readFileSync(path.join(root, 'public/manifest.json'), 'utf8'));
const popupHtml = readFileSync(path.join(root, 'public/popup.html'), 'utf8');

describe('extension manifest guardrails', () => {
  it('is Manifest V3 with a popup and icons', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.action.default_popup).toBe('popup.html');
    expect(Object.keys(manifest.icons)).toEqual(
      expect.arrayContaining(['16', '32', '48', '128'])
    );
  });

  it('requests only minimal permissions; API host access is optional', () => {
    expect(manifest.permissions.sort()).toEqual(['activeTab', 'scripting', 'storage']);
    // No standing host access: the configured API origin is requested
    // at runtime via optional permissions.
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
    // Content script is injected on demand, never declared for all sites.
    expect(manifest.content_scripts).toBeUndefined();
  });

  it('ships no remote code and a self-only CSP', () => {
    expect(manifest.content_security_policy.extension_pages).toContain("script-src 'self'");
    expect(popupHtml).not.toMatch(/<script[^>]+src="https?:/);
    expect(popupHtml).not.toMatch(/<link[^>]+href="https?:/);
    // The only URLs allowed are the optional host match patterns.
    const { optional_host_permissions: _patterns, ...rest } = manifest;
    expect(JSON.stringify(rest)).not.toMatch(/https?:\/\//);
  });

  it('masks the API key input', () => {
    expect(popupHtml).toMatch(/id="api-key"[^>]*type="password"|type="password"[^>]*id="api-key"/);
  });
});
