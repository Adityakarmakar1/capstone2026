# SiteIQ — Developer Quick Reference

## Prerequisites

- Node.js ≥ 20, pnpm ≥ 9
- Docker + Docker Compose
- Playwright (auto-downloaded by worker at runtime)

## Quick Start (Local)

```bash
# 1. Clone and install
cd siteiq
pnpm install

# 2. Start infrastructure
docker compose up mongo redis -d

# 3. Start all services in watch mode
pnpm dev:api    # :4000 — REST API
pnpm dev:worker # BullMQ consumer
pnpm dev:web    # :5173 — React dashboard
```

Or all at once (parallel):
```bash
pnpm dev
```

## Environment Variables

Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `MONGODB_URI` | `mongodb://localhost:27017/siteiq` | MongoDB connection string |
| `REDIS_URL` | `redis://localhost:6379` | Redis for BullMQ |
| `PORT` | `4000` | API port |
| `SITEIQ_JWT_SECRET` | — | Session signing secret (`openssl rand -hex 32`); required in production |
| `DEV_USER_EMAIL` | `dev@siteiq.local` | Pre-Phase-8 seeded user; first registration adopts its data |
| `SITEIQ_DEV_AUTH` | — | `1` = local-only credential-free dev login; ignored in production |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed frontend origin |
| `SCAN_MAX_PAGES_DEFAULT` | `25` | Default page budget |
| `SCAN_MAX_PAGES_HARD` | `100` | Hard page budget cap |
| `SCAN_CONCURRENCY_DEFAULT` | `2` | Default Playwright concurrency |
| `SCAN_CONCURRENCY_HARD` | `4` | Hard concurrency cap |

## Running Tests

```bash
# Unit tests only (SSRF, normalizer, config)
pnpm test:unit

# All tests
pnpm test

# Typecheck / build everything (fresh clone safe)
pnpm typecheck
pnpm build
```

Golden fixture tests (`packages/analyzers/src/__tests__/golden.test.ts`)
crawl fixture sites with Playwright and store observations in MongoDB.
Locally they skip silently when MongoDB is unreachable; in CI they run
against real MongoDB + Chromium with `SITEIQ_REQUIRE_GOLDEN=1`, which
makes a missing database fail the suite instead of passing silently.
To run them locally: start MongoDB (`docker compose up -d mongo`),
install the browser once
(`pnpm --filter @siteiq/crawler exec playwright install chromium`), then
`SITEIQ_REQUIRE_GOLDEN=1 pnpm --filter @siteiq/analyzers exec vitest run src/__tests__/golden.test.ts`.

## API Reference

Full OpenAPI spec available at runtime: `GET /openapi.json`

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check (DB, queue, uptime) |
| `/openapi.json` | GET | OpenAPI 3.1 spec |
| `/api/v1/auth/register` | POST | Register (first account adopts dev-user data) |
| `/api/v1/auth/login` | POST | Log in → JWT session token |
| `/api/v1/auth/me` | GET | Current user |
| `/api/v1/api-keys` | GET/POST | List / create API keys (session auth; raw key shown once) |
| `/api/v1/api-keys/:id` | DELETE | Revoke API key |
| `/api/v1/projects` | GET | List all projects |
| `/api/v1/projects` | POST | Create project |
| `/api/v1/projects/:id` | GET | Get project details |
| `/api/v1/projects/:id/scans` | POST | Start a scan |
| `/api/v1/scans/:id` | GET | Scan status + stats |
| `/api/v1/scans/:id/cancel` | POST | Request cancellation |
| `/api/v1/scans/:id/pages` | GET | Paginated crawled pages |
| `/api/v1/projects/:id/comparisons` | POST | Compare two completed scans (before/after) |
| `/api/v1/projects/:id/comparisons` | GET | Comparison history for a project |
| `/api/v1/comparisons/:id` | GET | One comparison with grouped findings |

### Start a Scan (curl example)

```bash
# With a write-scoped API key (create one in the dashboard → API Keys).
# Idempotency-Key makes CI retries safe: same key + same body replays.
curl -X POST http://localhost:4000/api/v1/projects/{projectId}/scans \
  -H "Content-Type: application/json" \
  -H "X-API-Key: siq_live_..." \
  -H "Idempotency-Key: ci-$GITHUB_RUN_ID" \
  -d '{"config": {"maxPages": 10}}'
```

## Docker (Full Stack)

```bash
# Full stack
docker compose up --build

# Services: mongo :27017 · redis :6379 · api :4000 · web :5173
```

## Monorepo Structure

```
siteiq/
├── apps/
│   ├── api/        Express API (port 4000)
│   ├── worker/     BullMQ crawler worker
│   └── web/        React + Vite dashboard (port 5173)
├── packages/
│   ├── shared/     Zod schemas, enums, config, utilities
│   ├── db/         Mongoose models + seed
│   ├── crawler/    Playwright crawler engine
│   └── analyzers/  Analyzer rules (SEO/security/performance/a11y/UX/content/e-commerce; 48 rules)
├── siteiq-fixtures/ Test HTTP servers with planted issues
└── docs/
    └── crawler.md  Crawler architecture reference
```

## Observation Types (stored per page)

`meta` · `headings` · `links` · `images` · `forms` · `scripts` · `stylesheets` · `response_headers` · `network_requests` · `cookies` · `accessibility` · `console` · `content` · `ux` · `ecommerce` · site-level `robots_txt` · `sitemap` · `tls` · `transport` · `external_metrics` (opt-in)

All analyzers in Phase 2+ re-run against stored observations — **no re-crawl required**.

## Phase Roadmap

| Phase | Scope |
|---|---|
| **0** ✅ | Foundation: monorepo, DB, API, Worker |
| **1** ✅ | Crawler: Playwright, SSRF, URL dedup, extractors |
| **2** ✅ | Core analysis: SEO, UX, accessibility, content, performance rules; optional PageSpeed/CrUX |
| **3** ✅ | Cybersecurity: TLS, transport, headers, cookies, OWASP mapping, scope report |
| **4** ✅ | AI intelligence (evidence-only explanations, AIRun traces; needs own `SITEIQ_AI_API_KEY`) |
| **5** ✅ | E-commerce intelligence (detection-gated product/price/availability/rating/trust checks) |
| **6** ✅ | GitHub developer agent (read-only repo analysis + patch proposals) |
| **7** ✅ | Validation + before/after comparison (fingerprint diff, verdict, warnings) |
| **8** ✅ | REST API + API keys (JWT auth, hashed scoped keys, idempotency) |
| **9** ✅ | Browser extension / SDK (typed client + MV3 extension; store publishing not done) |
| **10** ✅ | CI (GitHub Actions) + scan quality gate + hardening; CD deploy pending hosting decision |

## AI explanations (Phase 4)

Finding explanations are evidence-only: rules establish facts, the LLM
only explains stored evidence, and output is stored only after strict
JSON-schema validation (see `apps/api/src/ai/explain.ts`). Every attempt
is traced in the `AIRun` collection (model, prompt version, input hash,
output, usage, latency — never the key).

Setup: create a separate free Groq key for SiteIQ at
[console.groq.com](https://console.groq.com), set `SITEIQ_AI_API_KEY`
in `.env` (optionally `SITEIQ_AI_MODEL` / `SITEIQ_AI_BASE_URL` for any
OpenAI-compatible provider), restart the API, then use
**Explain with AI** in a finding's detail drawer. Without a key the UI
shows AI as not configured; there is no mock fallback. Explanations are
cached per finding + evidence hash + model + prompt version.

## Auth + API keys (Phase 8)

Email/password accounts with scrypt-hashed passwords and HS256 JWT
sessions (`SITEIQ_JWT_SECRET`; generate with `openssl rand -hex 32`).
All `/api/v1` routes require auth except register/login; `/health` and
`/openapi.json` stay public.

**First-run migration:** data created under the old seeded dev user
(`DEV_USER_EMAIL`) is adopted by the first registered account — same
user id, so projects/scans keep their owner. Just register in the
dashboard; no seed step needed anymore. `SITEIQ_DEV_AUTH=1` restores
credential-free dev login for local work only (ignored in production).

**API keys** (`siq_live_...`) are shown once, stored as SHA-256 hash +
display prefix, carry `read`/`write` scopes (read keys cannot mutate),
can be restricted to one project, track `lastUsedAt`, and can be
revoked (revoked keys fail immediately). Send via `X-API-Key` header
(or `Authorization: Bearer`). Keys cannot manage other keys — that
needs a logged-in session. Scan creation accepts an `Idempotency-Key`
header for safe retries.

## E-commerce checks (Phase 5)

The crawler stores an `ecommerce` observation per page: Product structured
data (JSON-LD incl. `@graph`, microdata), offers, ratings, visible prices,
buy actions, cart/checkout/policy links — structured fields only, no page
text. Rules are detection-gated: product rules run only on product-like
pages (Product schema, `og:type=product`, add-to-cart + price, product URL
+ price) and site rules only when commerce is detected in the scan. A
non-commerce site gets zero e-commerce findings and no e-commerce score
category. Read-only: checkout is observed, never submitted. Fixtures:
`startEcommerceIssues`, `startEcommerceClean`, `startNonCommerceBlog` in
`siteiq-fixtures`.

## CI (Phase 10)

`.github/workflows/ci.yml` runs on push/PR to `main` with three jobs:

- **verify** — frozen install, `pnpm typecheck`, unit/API/gate tests
  (golden tests excluded explicitly), `pnpm build`.
- **golden** — MongoDB + Redis services, Playwright Chromium, golden
  fixture tests with `SITEIQ_REQUIRE_GOLDEN=1` (fail-loud, no silent pass).
- **docker** — builds the api/worker/web images (build only, no push).

Node 22, pnpm pinned via `packageManager` in `package.json`
(`corepack enable` locally gives you the same version).

## Scan quality gate (Phase 10)

Deterministic PASS/WARN/FAIL from stored scores — never AI text.
Exit codes: `0` pass/warn, `1` fail, `2` operational error.

```bash
# Trigger a scan and gate it (write-scoped API key from the dashboard)
SITEIQ_API_KEY=siq_live_... SITEIQ_PROJECT_ID=<projectId> \
  pnpm quality-gate --min-overall 80 --max-critical 0 --max-high 5 \
  --category security=90

# Or gate an existing scan (read-scoped key is enough)
SITEIQ_API_KEY=siq_live_... pnpm quality-gate --scan <scanId> --config gate.json
```

`gate.json`: `{ "fail": { "minOverall": 80, "maxCritical": 0,
"categoryMinimums": { "security": 90 } }, "warn": { "minOverall": 90 } }`.
Categories that were not scored (e.g. e-commerce on a non-commerce site)
are skipped, not failed. Scan creation sends an `Idempotency-Key`
(derived from the GitHub run in Actions), so CI retries never duplicate
scans. `.github/workflows/quality-gate.yml` is a manual workflow that
runs the gate against a reachable instance using the
`SITEIQ_API_BASE_URL` / `SITEIQ_API_KEY` / `SITEIQ_PROJECT_ID` secrets.
It does not deploy anything — CD waits on a hosting decision.

## Hardening notes (Phase 10)

- `/health` is readiness: real MongoDB + Redis (BullMQ) checks, `503`
  unless both are connected.
- API/worker shut down gracefully on SIGTERM/SIGINT (drain, close
  queues, disconnect DB, hard-exit timeout).
- Helmet headers, 1 MB body limit, request IDs (`x-request-id`),
  production 5xx responses never leak internals.
- Dockerfiles fail on type errors (no `|| true`), run non-root, and the
  worker image tag matches the lockfile Playwright version.

## GitHub developer agent (Phase 6)

Connect a repository per project from the dashboard (**GitHub Repo** on a
project card) as `owner/name` or a github.com URL. Public repos work
without a token (GitHub allows ~60 unauthenticated API requests/hour);
an optional user-supplied token enables private repos and higher limits.
Tokens are stored AES-GCM encrypted (key derived from
`SITEIQ_GITHUB_TOKEN_SECRET`, falling back to `SITEIQ_JWT_SECRET`),
never returned by the API, and connect/disconnect require a logged-in
session (API keys cannot manage credentials).

Analysis is read-only and deterministic: recursive tree + a bounded set
of file contents via the GitHub REST API, never executing repository
code. Checks (finding-style, with evidence paths): README presence/
quality, license, CI workflows, lockfile vs manifests, committed
`.env`/key files, `package.json` parse + unpinned deps, test presence,
Dockerfile, `.gitignore` coverage, `SECURITY.md`, and branch protection
(reported **unknown** when the token lacks admin permission). Tree
truncation and rate-limit state are surfaced in the scope report.

Latest website-scan findings are mapped to **candidate** source files
(path inference with confidence labels — never claimed certainty).
Fix proposals are downloadable unified diffs for a bounded set of
issues (`.gitignore`, README skeleton, CI workflow, `SECURITY.md`,
title/meta placeholders, security-headers snippet). SiteIQ never
commits, branches, or opens PRs — PR creation is explicitly not built;
apply a proposal yourself with `git apply siteiq-<id>.patch` after
review. Dependency CVE/GHSA advisories are not queried in this phase.

## Browser extension / SDK (Phase 9)

`packages/sdk` (`@siteiq/sdk`) is a zero-dependency typed client for
the API: projects, scans (idempotency-key support), findings,
comparisons, AI explanations, repository analysis, health, plus a
`waitForScan` polling helper with timeout/abort. Errors map the API
envelope to typed classes (`SiteIQAuthError`, `SiteIQNotFoundError`,
`SiteIQValidationError`, `SiteIQRateLimitError`, `SiteIQTimeoutError`,
`SiteIQNetworkError`). See `packages/sdk/README.md`. It is private to
the monorepo (not published to npm).

`apps/extension` is a Chrome MV3 thin client — no duplicate scanner.
Quick local checks (title/meta/H1/alt/viewport/lang/canonical) run
deterministically in the current tab and are labelled as not-a-scan;
"Run full scan" creates a real scan of the current tab URL via the SDK
and polls compact status/scores/findings, deep-linking to the
dashboard for full evidence. Build with
`pnpm --filter @siteiq/extension run build`, then load
`apps/extension/dist` unpacked via `chrome://extensions` (Developer
mode). Permissions are `activeTab`/`scripting`/`storage` only; API
origin access is an optional host permission requested at runtime for
the configured origin. Settings (API/dashboard URL, API key, project
ID) live in `chrome.storage.local`, never synced. Chrome Web Store
publishing is not done.

With Phase 9, all 11 blueprint phases are implemented. Honest
remaining gaps: CD deployment (hosting decision pending), GitHub PR
creation from proposals (human-reviewed diffs only), extension store
publishing, and authenticated assessment mode.
