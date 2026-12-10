import { SiteIQClient, SiteIQError } from '@siteiq/sdk';
import type { QuickCheck } from './quick-checks.js';

/**
 * Popup (Phase 9): thin client around the existing API — no duplicate
 * scanner. Quick checks run locally in the tab; a full scan is created
 * on the user's own SiteIQ API with their API key and polled for
 * compact status/scores/findings, deep-linking to the dashboard for
 * full evidence. Closing the popup stops polling; the scan itself
 * continues server-side and the last scan id is remembered locally.
 */

interface Settings {
  apiBaseUrl: string;
  dashboardUrl: string;
  apiKey: string;
  projectId: string;
}

const DEFAULTS: Settings = {
  apiBaseUrl: 'http://localhost:4000',
  dashboardUrl: 'http://localhost:5173',
  apiKey: '',
  projectId: '',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let currentTab: chrome.tabs.Tab | undefined;
let settings: Settings = { ...DEFAULTS };

function setStatus(id: string, text: string) {
  $(id).textContent = text;
}

async function loadSettings(): Promise<void> {
  const stored = await chrome.storage.local.get('siteiqSettings');
  const saved = (stored.siteiqSettings ?? {}) as Partial<Settings>;
  settings = { ...DEFAULTS, ...saved };
  $<HTMLInputElement>('api-base-url').value = settings.apiBaseUrl;
  $<HTMLInputElement>('dashboard-url').value = settings.dashboardUrl;
  $<HTMLInputElement>('api-key').value = settings.apiKey;
  $<HTMLInputElement>('project-id').value = settings.projectId;
}

/**
 * Ask Chrome for host access to the configured API origin only.
 * Must be called from a user gesture (Save / Run scan click).
 */
async function ensureApiPermission(apiBaseUrl: string): Promise<boolean> {
  let origin: string;
  try {
    origin = new URL(apiBaseUrl).origin;
  } catch {
    return false;
  }
  const pattern = `${origin}/*`;
  if (await chrome.permissions.contains({ origins: [pattern] })) return true;
  return chrome.permissions.request({ origins: [pattern] });
}

async function saveSettings(): Promise<void> {
  settings = {
    apiBaseUrl: $<HTMLInputElement>('api-base-url').value.trim() || DEFAULTS.apiBaseUrl,
    dashboardUrl: $<HTMLInputElement>('dashboard-url').value.trim() || DEFAULTS.dashboardUrl,
    apiKey: $<HTMLInputElement>('api-key').value.trim(),
    projectId: $<HTMLInputElement>('project-id').value.trim(),
  };
  await chrome.storage.local.set({ siteiqSettings: settings });
  const granted = await ensureApiPermission(settings.apiBaseUrl);
  setStatus(
    'settings-status',
    granted
      ? 'Saved. API origin permission granted.'
      : 'Saved, but Chrome did not grant access to the API origin — full scans will fail until you allow it.'
  );
}

function renderChecks(checks: QuickCheck[]) {
  const list = $('checks');
  list.replaceChildren(
    ...checks.map((check) => {
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.innerHTML = '';
      const badge = document.createElement('span');
      badge.className = check.status;
      badge.textContent = check.status.toUpperCase();
      label.append(badge, document.createTextNode(` ${check.label}`));
      const detail = document.createElement('span');
      detail.className = 'detail';
      detail.textContent = check.detail;
      li.append(label, detail);
      return li;
    })
  );
}

async function runQuickChecks() {
  if (!currentTab?.id || !currentTab.url) {
    setStatus('checks-status', 'No active tab found.');
    return;
  }
  if (!/^https?:\/\//.test(currentTab.url)) {
    setStatus('checks-status', 'Quick checks only run on http(s) pages.');
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      files: ['content.js'],
    });
    const response = (await chrome.tabs.sendMessage(currentTab.id, {
      type: 'siteiq:quick-checks',
    })) as { checks: QuickCheck[] } | undefined;
    if (!response?.checks) throw new Error('No response from the page.');
    renderChecks(response.checks);
    setStatus('checks-status', '');
  } catch (err) {
    setStatus(
      'checks-status',
      `Could not run quick checks on this page (${err instanceof Error ? err.message : String(err)}).`
    );
  }
}

function dashboardScanUrl(scanId: string): string {
  return `${settings.dashboardUrl.replace(/\/+$/, '')}/scans/${scanId}`;
}

async function showScanResult(client: SiteIQClient, scanId: string) {
  const scan = await client.getScan(scanId);
  const result = $('scan-result');
  result.hidden = false;
  const scores = scan.scores;
  $('scan-scores').textContent =
    scan.status === 'completed' && scores
      ? `Overall ${Math.round(scores.overall)} · ` +
        Object.entries(scores.byCategory)
          .map(([k, v]) => `${k} ${Math.round(v)}`)
          .join(' · ')
      : `Status: ${scan.status}${scan.errorMessage ? ` — ${scan.errorMessage}` : ''}`;
  $<HTMLAnchorElement>('dashboard-link').href = dashboardScanUrl(scanId);

  const list = $('scan-findings');
  list.replaceChildren();
  if (scan.status === 'completed') {
    try {
      const findings = await client.listFindings(scanId, { status: 'open', limit: 5 });
      list.replaceChildren(
        ...findings.data.map((f) => {
          const li = document.createElement('li');
          const sev = document.createElement('span');
          sev.className = 'sev';
          sev.textContent = f.severity;
          li.append(sev, document.createTextNode(` ${f.title}`));
          return li;
        })
      );
      if (findings.pagination.total > findings.data.length) {
        const li = document.createElement('li');
        li.textContent = `…and ${findings.pagination.total - findings.data.length} more in the dashboard.`;
        list.append(li);
      }
    } catch {
      // Compact findings are best-effort; the dashboard link still works.
    }
  }
}

async function runFullScan() {
  const button = $<HTMLButtonElement>('run-scan');
  if (!currentTab?.url || !/^https?:\/\//.test(currentTab.url)) {
    setStatus('scan-status', 'Open an http(s) page first — only the current tab becomes the target.');
    return;
  }
  if (!settings.apiKey || !settings.projectId) {
    setStatus('scan-status', 'Add your API key and project ID in Settings first.');
    $<HTMLDetailsElement>('settings').open = true;
    return;
  }
  if (!(await ensureApiPermission(settings.apiBaseUrl))) {
    setStatus('scan-status', 'Chrome needs permission to contact your SiteIQ API origin.');
    return;
  }

  const client = new SiteIQClient({ baseUrl: settings.apiBaseUrl, apiKey: settings.apiKey });
  button.disabled = true;
  try {
    setStatus('scan-status', 'Creating scan…');
    const { scanId } = await client.createScan(settings.projectId, {
      targetUrl: currentTab.url,
      idempotencyKey: `extension-${crypto.randomUUID()}`,
    });
    await chrome.storage.local.set({
      siteiqLastScan: { scanId, url: currentTab.url, startedAt: Date.now() },
    });
    setStatus('scan-status', 'Scan queued… (closing this popup does not cancel it)');
    const scan = await client.waitForScan(scanId, {
      pollMs: 3_000,
      timeoutMs: 600_000,
      onPoll: (s) =>
        setStatus(
          'scan-status',
          `Scan ${s.status}${s.analysisStatus ? ` · analysis ${s.analysisStatus}` : ''}…`
        ),
    });
    setStatus('scan-status', scan.status === 'completed' ? 'Scan complete.' : `Scan ${scan.status}.`);
    await showScanResult(client, scanId);
  } catch (err) {
    const message =
      err instanceof SiteIQError
        ? `${err.message} (${err.code})`
        : err instanceof Error
          ? err.message
          : String(err);
    setStatus('scan-status', `Full scan failed: ${message}`);
  } finally {
    button.disabled = false;
  }
}

async function restoreLastScan() {
  if (!settings.apiKey) return;
  const stored = await chrome.storage.local.get('siteiqLastScan');
  const last = stored.siteiqLastScan as { scanId?: string } | undefined;
  if (!last?.scanId) return;
  try {
    const client = new SiteIQClient({ baseUrl: settings.apiBaseUrl, apiKey: settings.apiKey });
    await showScanResult(client, last.scanId);
    setStatus('scan-status', 'Last scan from this extension:');
  } catch {
    // Stale/foreign scan id — ignore quietly.
  }
}

async function init() {
  await loadSettings();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  const urlEl = $('tab-url');
  urlEl.textContent = tab?.url ?? 'No active tab URL';
  urlEl.title = tab?.url ?? '';
  $('save-settings').addEventListener('click', () => void saveSettings());
  $('run-scan').addEventListener('click', () => void runFullScan());
  await runQuickChecks();
  await restoreLastScan();
}

void init();
