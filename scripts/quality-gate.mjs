#!/usr/bin/env node
/**
 * SiteIQ scan quality gate (Phase 10).
 *
 * Triggers (or fetches) a scan through the SiteIQ API using an API key,
 * waits for crawl + analysis to finish, then evaluates deterministic
 * thresholds — never AI text. Exit codes: 0 = PASS or WARN, 1 = FAIL,
 * 2 = operational error (bad config, API unreachable, scan failed...).
 *
 * Usage:
 *   SITEIQ_API_KEY=siq_live_... SITEIQ_PROJECT_ID=<id> pnpm quality-gate
 *   node scripts/quality-gate.mjs --project <id> --min-overall 80 \
 *     --max-critical 0 --max-high 5 --category security=90 --category seo=70
 *   node scripts/quality-gate.mjs --scan <scanId> --config gate.json
 *
 * Env: SITEIQ_API_BASE_URL (default http://localhost:4000),
 *      SITEIQ_API_KEY (required; write scope to trigger, read to fetch),
 *      SITEIQ_PROJECT_ID, SITEIQ_SCAN_ID, SITEIQ_TARGET_URL.
 *
 * Config file JSON:
 *   { "fail": { "minOverall": 80, "maxCritical": 0, "maxHigh": 5,
 *               "categoryMinimums": { "security": 90 } },
 *     "warn": { "minOverall": 90 } }
 * CLI flags override the config's fail thresholds.
 */
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const DEFAULT_THRESHOLDS = {
  fail: { maxCritical: 0 },
  warn: {},
};

function toNumber(value, flag) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${flag} must be a number, got "${value}"`);
  return n;
}

export function parseArgs(argv) {
  const args = { categoryMinimums: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[++i];
    };
    switch (arg) {
      case '--project': args.projectId = next(); break;
      case '--scan': args.scanId = next(); break;
      case '--target-url': args.targetUrl = next(); break;
      case '--base-url': args.baseUrl = next(); break;
      case '--config': args.configPath = next(); break;
      case '--min-overall': args.minOverall = toNumber(next(), arg); break;
      case '--max-critical': args.maxCritical = toNumber(next(), arg); break;
      case '--max-high': args.maxHigh = toNumber(next(), arg); break;
      case '--timeout-ms': args.timeoutMs = toNumber(next(), arg); break;
      case '--poll-ms': args.pollMs = toNumber(next(), arg); break;
      case '--category': {
        const [name, value] = next().split('=');
        if (!name || value === undefined) throw new Error('--category expects name=score, e.g. security=90');
        args.categoryMinimums[name] = toNumber(value, arg);
        break;
      }
      case '--help':
      case '-h': args.help = true; break;
      default: throw new Error(`Unknown argument: ${arg} (see --help)`);
    }
  }
  return args;
}

export function mergeThresholds(config, args) {
  const fail = { ...DEFAULT_THRESHOLDS.fail, ...(config?.fail ?? {}) };
  const warn = { ...DEFAULT_THRESHOLDS.warn, ...(config?.warn ?? {}) };
  fail.categoryMinimums = { ...(config?.fail?.categoryMinimums ?? {}), ...args.categoryMinimums };
  if (args.minOverall !== undefined) fail.minOverall = args.minOverall;
  if (args.maxCritical !== undefined) fail.maxCritical = args.maxCritical;
  if (args.maxHigh !== undefined) fail.maxHigh = args.maxHigh;
  return { fail, warn };
}

function checkThresholds(scores, t, level) {
  const lines = [];
  let violated = false;
  const counts = scores.countsBySeverity ?? {};
  const byCategory = scores.byCategory ?? {};

  const check = (label, actual, ok, expectation) => {
    lines.push({ level, label, actual, expectation, ok });
    if (!ok) violated = true;
  };

  if (t.minOverall !== undefined) {
    check('overall score', scores.overall, scores.overall >= t.minOverall, `>= ${t.minOverall}`);
  }
  if (t.maxCritical !== undefined) {
    const actual = counts.critical ?? 0;
    check('critical findings', actual, actual <= t.maxCritical, `<= ${t.maxCritical}`);
  }
  if (t.maxHigh !== undefined) {
    const actual = counts.high ?? 0;
    check('high findings', actual, actual <= t.maxHigh, `<= ${t.maxHigh}`);
  }
  for (const [category, minimum] of Object.entries(t.categoryMinimums ?? {})) {
    if (!(category in byCategory)) {
      // e.g. e-commerce on a non-commerce site: not applicable, not a fail.
      lines.push({ level, label: `${category} score`, actual: 'n/a', expectation: `>= ${minimum}`, ok: true, skipped: true });
      continue;
    }
    check(`${category} score`, byCategory[category], byCategory[category] >= minimum, `>= ${minimum}`);
  }
  return { lines, violated };
}

/**
 * Pure threshold evaluation. `scan` is the API scan object (needs scores).
 * Returns { verdict: 'PASS'|'WARN'|'FAIL', lines: [...] }.
 */
export function evaluateGate(scan, thresholds) {
  if (!scan?.scores) {
    return {
      verdict: 'FAIL',
      lines: [{ level: 'fail', label: 'scores present', actual: 'missing', expectation: 'present', ok: false }],
    };
  }
  const fail = checkThresholds(scan.scores, thresholds.fail ?? {}, 'fail');
  const warn = checkThresholds(scan.scores, thresholds.warn ?? {}, 'warn');
  const verdict = fail.violated ? 'FAIL' : warn.violated ? 'WARN' : 'PASS';
  return { verdict, lines: [...fail.lines, ...warn.lines] };
}

const TERMINAL = new Set(['completed', 'failed', 'canceled']);

export async function runGate({
  args = {},
  env = process.env,
  fetchFn = fetch,
  log = console.log,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
} = {}) {
  const baseUrl = (args.baseUrl || env.SITEIQ_API_BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
  const apiKey = env.SITEIQ_API_KEY;
  if (!apiKey) throw new Error('SITEIQ_API_KEY is required (create one in the dashboard -> API Keys)');
  const projectId = args.projectId || env.SITEIQ_PROJECT_ID;
  let scanId = args.scanId || env.SITEIQ_SCAN_ID;
  const targetUrl = args.targetUrl || env.SITEIQ_TARGET_URL;
  const timeoutMs = args.timeoutMs ?? 600_000;
  const pollMs = args.pollMs ?? 5_000;

  let config = null;
  if (args.configPath) config = JSON.parse(await readFile(args.configPath, 'utf8'));
  const thresholds = mergeThresholds(config, args);

  const headers = { 'X-API-Key': apiKey, 'Content-Type': 'application/json' };
  const api = async (path, options = {}) => {
    const res = await fetchFn(`${baseUrl}${path}`, { ...options, headers: { ...headers, ...options.headers } });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message = body?.error?.message || res.statusText || 'request failed';
      throw new Error(`SiteIQ API ${options.method ?? 'GET'} ${path} -> ${res.status}: ${message}`);
    }
    return body;
  };

  if (!scanId) {
    if (!projectId) throw new Error('Provide --project <id> (or SITEIQ_PROJECT_ID), or --scan <id> to gate an existing scan');
    // Idempotency-Key makes CI retries safe: same run replays, never duplicates.
    const runKey = env.GITHUB_RUN_ID
      ? `quality-gate-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? '1'}`
      : `quality-gate-${randomUUID()}`;
    const created = await api(`/api/v1/projects/${encodeURIComponent(projectId)}/scans`, {
      method: 'POST',
      headers: { 'Idempotency-Key': runKey },
      body: JSON.stringify(targetUrl ? { targetUrl } : {}),
    });
    scanId = created?.data?.scanId;
    if (!scanId) throw new Error('Scan creation response did not include a scanId');
    log(`Triggered scan ${scanId} for project ${projectId}`);
  } else {
    log(`Gating existing scan ${scanId}`);
  }

  const deadline = now() + timeoutMs;
  let scan = null;
  for (;;) {
    const body = await api(`/api/v1/scans/${encodeURIComponent(scanId)}`);
    scan = body?.data;
    if (!scan) throw new Error('Scan response did not include scan data');
    const analysisDone = ['completed', 'failed'].includes(scan.analysisStatus) || scan.analysisStatus == null;
    if (TERMINAL.has(scan.status) && (scan.status !== 'completed' || analysisDone)) break;
    if (now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for scan ${scanId} (status=${scan.status}, analysis=${scan.analysisStatus})`);
    }
    log(`  scan ${scan.status}${scan.analysisStatus ? ` / analysis ${scan.analysisStatus}` : ''} — waiting...`);
    await sleep(pollMs);
  }

  if (scan.status !== 'completed') {
    log(`FAIL: scan ended as ${scan.status}${scan.errorMessage ? ` (${scan.errorMessage})` : ''}`);
    return { verdict: 'FAIL', scan, lines: [] };
  }
  if (scan.analysisStatus === 'failed') {
    log('FAIL: scan completed but analysis failed — no scores to gate on');
    return { verdict: 'FAIL', scan, lines: [] };
  }

  const { verdict, lines } = evaluateGate(scan, thresholds);
  log(`Scan ${scanId} — overall ${scan.scores?.overall ?? 'n/a'}, findings ${scan.scores?.totalFindings ?? 'n/a'}`);
  for (const line of lines) {
    const mark = line.skipped ? 'SKIP' : line.ok ? ' ok ' : line.level === 'fail' ? 'FAIL' : 'WARN';
    log(`  [${mark}] ${line.label}: ${line.actual} (expected ${line.expectation})`);
  }
  log(`Quality gate: ${verdict}`);
  return { verdict, scan, lines };
}

const HELP = `SiteIQ scan quality gate
Usage: node scripts/quality-gate.mjs [options]
  --project <id>       Project to scan (or SITEIQ_PROJECT_ID)
  --scan <id>          Gate an existing scan instead of triggering one
  --target-url <url>   Override the project's root URL for this scan
  --base-url <url>     SiteIQ API base (or SITEIQ_API_BASE_URL)
  --config <file>      JSON thresholds { fail: {...}, warn: {...} }
  --min-overall <n>    Fail below this overall score
  --max-critical <n>   Fail above this many critical findings (default 0)
  --max-high <n>       Fail above this many high findings
  --category name=<n>  Fail below this category score (repeatable)
  --timeout-ms <n>     Max wait for scan+analysis (default 600000)
  --poll-ms <n>        Poll interval (default 5000)
Env: SITEIQ_API_KEY (required), SITEIQ_API_BASE_URL, SITEIQ_PROJECT_ID,
     SITEIQ_SCAN_ID, SITEIQ_TARGET_URL
Exit: 0 PASS/WARN, 1 FAIL, 2 operational error`;

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (args.help) {
    console.log(HELP);
    return;
  }
  try {
    const { verdict } = await runGate({ args });
    process.exit(verdict === 'FAIL' ? 1 : 0);
  } catch (err) {
    console.error(`Quality gate error: ${err.message}`);
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
