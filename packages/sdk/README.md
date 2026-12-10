# @siteiq/sdk

Typed TypeScript client for the SiteIQ API. Zero runtime dependencies;
works anywhere with `fetch` (Node 18+, browsers, workers).

## Usage

```ts
import { SiteIQClient, SiteIQAuthError } from '@siteiq/sdk';

const siteiq = new SiteIQClient({
  baseUrl: 'http://localhost:4000', // API origin; trailing /api/v1 also accepted
  apiKey: process.env.SITEIQ_API_KEY, // siq_live_... from Dashboard → API Keys
});

// Trigger a scan (write-scoped key) with a safe-retry idempotency key
const { scanId } = await siteiq.createScan(projectId, {
  targetUrl: 'https://example.com/',
  idempotencyKey: 'ci-run-42',
});

// Wait for crawl + analysis, then read compact results
const scan = await siteiq.waitForScan(scanId, {
  pollMs: 3_000,
  timeoutMs: 600_000,
  onPoll: (s) => console.log(s.status, s.analysisStatus),
});
console.log('overall', scan.scores?.overall);

const findings = await siteiq.listFindings(scanId, { severity: 'high', limit: 20 });
for (const f of findings.data) console.log(f.severity, f.title);
```

## Surface

- `health()`
- Projects: `listProjects`, `createProject`, `getProject`
- Scans: `listScans`, `createScan` (idempotency key), `getScan`,
  `cancelScan`, `waitForScan` (polling with timeout/abort/`onPoll`)
- Findings: `listFindings` (filters + pagination), `updateFinding`
- Comparisons: `createComparison`, `listComparisons`, `getComparison`
- AI: `explainFinding`, `getExplanation`
- Repository (Phase 6): `getRepository`, `analyzeRepository`,
  `listRepoAnalyses`, `getRepoAnalysis`. Connecting a repository stores
  a credential and requires a dashboard session, so it is not exposed
  to API keys.

Every method accepts `{ signal, timeoutMs }` request options.

## Errors

API failures throw typed errors carrying `status`, `code`, `details`,
and any `data` payload from the error envelope:

- `SiteIQAuthError` (401/403), `SiteIQNotFoundError` (404),
  `SiteIQValidationError` (400/422), `SiteIQRateLimitError` (429,
  with `retryAfterSeconds` when sent), `SiteIQError` (everything else)
- `SiteIQTimeoutError` — per-request timeout, or `waitForScan` budget
  exhausted (`error.lastScan` holds the last observed state)
- `SiteIQNetworkError` — fetch itself failed (API unreachable)

```ts
try {
  await siteiq.listProjects();
} catch (err) {
  if (err instanceof SiteIQAuthError) console.error('check the API key:', err.code);
  else throw err;
}
```

## Notes

- The package is private to this monorepo for now (not published to npm).
- Read-scoped keys can fetch; triggering scans/comparisons/analysis
  needs a write-scoped key. Project-scoped keys only see their project.
