# Crawler Documentation

## Overview

The SiteIQ crawler (`packages/crawler`) uses Playwright/Chromium to crawl web pages and capture structured observations. It is deliberately separated from the API (which never launches a browser) and the worker (which orchestrates jobs).

## Readiness Strategy

For each page, the crawler waits for content to be ready before capturing:

1. **`domcontentloaded`** — Initial navigation completes
2. **`load`** — Window load event fires (capped at 10s)
3. **Network idle** — No in-flight requests for 500ms (capped at 5s)
4. **DOM stability** — No mutations for 300ms (capped at 3s)

The `readiness` condition that ended the wait is stored in the page's load metadata.

## URL Normalization

Normalization steps applied to every discovered URL:

1. Resolve against the page's final URL
2. Drop fragments (`#section`)
3. Lowercase scheme and host
4. Strip default ports (`:80` for http, `:443` for https)
5. Remove trailing-dot hosts (`example.com.` → `example.com`)
6. Collapse dot-segments (`/a/../b` → `/b`)
7. Apply query-string policy (see below)

## Query-String Policy

Configured via `config.queryStringPolicy`:

| Policy | Behaviour |
|--------|-----------|
| `sorted_capped` (default) | Strip known tracking params, sort remaining, cap to `maxQueryVariantsPerPath` distinct variants per path |
| `strip` | Remove all query parameters |
| `keep` | Keep all parameters as-is (still bounded by `maxPages`) |

**Tracking params stripped:** `utm_*`, `gclid`, `fbclid`, `msclkid`, `twclid`, `li_fat_id`, `_ga`, `_gl`, `mc_cid`, and others.

## SSRF Protection

Applied at three points:

1. **API submission** — `validateURLWithDNS()` on the target URL before the scan is queued
2. **Worker navigation** — Re-validated before each page navigation
3. **Browser route interception** — Every request (including subresources and redirects) is checked via `context.route('**/*')`

**Blocked ranges:** loopback, RFC-1918 private, link-local (169.254/16), CGNAT (100.64/10), multicast, ULA, cloud metadata (169.254.169.254, fd00:ec2::254, metadata.google.internal), IPv4-mapped IPv6 of any blocked range.

**Known gap:** DNS rebinding — the crawler resolves and validates before navigation, but a malicious server could change DNS resolution between validation and the actual TCP connection. Residual risk is documented; mitigation via `--host-resolver-rules` is fragile in Chromium.

## Budgets

| Budget | Default | Hard Max | Config Key |
|--------|---------|----------|------------|
| Max pages | 25 | 100 | `maxPages` |
| Navigation timeout | 20s | 60s | `navigationTimeoutMs` |
| Total timeout | 5 min | 10 min | `totalTimeoutMs` |
| Concurrency | 2 | 4 | `concurrency` |
| Links per page | 500 | (fixed) | — |
| Network records per page | 200 | (fixed) | — |

When `totalTimeoutMs` is hit, the scan ends with `status=completed` and `stats.terminatedBy='total_timeout'`. Partial results are retained.

## Cancellation

1. API sets `scan.cancelRequestedAt`
2. Worker polls this field between pages and at readiness checkpoints
3. On cancel: stop dispatching, abort in-flight navigations via `AbortSignal`, close browser context
4. Persists `status=canceled` with all pages captured so far

## Observation Types

Each page produces one document per observation type, stored in `PageObservation`:

| Type | Contents |
|------|----------|
| `meta` | title, description, og:*, twitter:*, canonical, viewport, robots |
| `headings` | h1–h6 in document order with text |
| `links` | href, text, rel, same-origin flag |
| `images` | src, alt, natural/rendered size, loading attr |
| `forms` | action, method, inputs with label association, autocomplete |
| `scripts` | src, inline flag, async/defer, type |
| `stylesheets` | href, rel, media |
| `response_headers` | all HTTP response headers |
| `network_requests` | URL, resource type, status, timing, from-cache |
| `cookies` | name, domain, path, Secure, HttpOnly, SameSite, expires |

Cookies are captured raw so Phase 3's insecure-cookie rule needs no re-crawl.
`schemaVersion` is stored on every observation so the schema can evolve without breaking existing evidence.
