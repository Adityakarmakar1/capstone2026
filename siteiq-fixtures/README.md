# siteiq-fixtures

Tiny Node HTTP servers for testing the SiteIQ crawler and analyzers.
Each fixture has a planted issue documented below.

## Fixture Inventory

| Fixture | Planted Issue | Expected Rule ID | Severity |
|---------|--------------|------------------|----------|
| `static-basic` | Missing meta description | `seo.meta-description.missing` | medium |
| `a11y-images` | Images without alt text | `a11y.image-alt.missing` | high |
| `sec-headers` | No CSP header | `sec.csp.missing` | medium |
| `sec-cookie` | Cookie without Secure/HttpOnly | `sec.cookie.insecure` | medium |
| `mixed-content` | HTTP asset on page | `sec.mixed-content` | high |
| `broken-link` | Link to 404 | `seo.link.broken` | medium |
| `perf-image` | Oversized image | `perf.image.oversized` | medium |
| `perf-slow` | 3 second delay | `perf.response.slow` | low |
| `ux-forms` | Inputs without labels | `a11y.form-label.missing` | high |
| `spa-app` | Client-rendered SPA routes | crawler-only | n/a |
| `redirects` | 301→302 chains, loops, 404, 500 | crawler-only | n/a |
| `query-explosion` | Infinite `?page=N&sort=` combos | crawler-only | n/a |
| `hang` | Never responds (timeout test) | crawler-only | n/a |
| `ssrf-bait` | Links to 127.0.0.1, metadata, file:// | crawler-only | n/a |

## Usage in tests

```ts
import { startStaticBasic, startBrokenLink } from 'siteiq-fixtures';
import { setTestAllowlist } from '@siteiq/crawler';

let server: FixtureServer;

beforeAll(async () => {
  server = await startStaticBasic();
  // Allow the fixture IP in tests
  setTestAllowlist([new URL(server.url).host]);
});

afterAll(() => server.close());

it('crawls static fixture', async () => {
  // ... use server.url
});
```

## Machine-readable expectations

`src/expectations.ts` exports `expectations[]` — used by Phase 2/3 tests
to assert analyzer findings against stored observations, without re-crawling.
