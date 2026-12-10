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

# 3. Seed dev user
pnpm db:seed

# 4. Start all services in watch mode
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
| `DEV_USER_EMAIL` | `dev@siteiq.local` | Phase 0 dev user |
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
```

## API Reference

Full OpenAPI spec available at runtime: `GET /openapi.json`

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check (DB, queue, uptime) |
| `/openapi.json` | GET | OpenAPI 3.1 spec |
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
curl -X POST http://localhost:4000/api/v1/projects/{projectId}/scans \
  -H "Content-Type: application/json" \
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
│   └── analyzers/  Analyzer rules (SEO/security/performance/a11y/UX/content)
├── siteiq-fixtures/ Test HTTP servers with planted issues
└── docs/
    └── crawler.md  Crawler architecture reference
```

## Observation Types (stored per page)

`meta` · `headings` · `links` · `images` · `forms` · `scripts` · `stylesheets` · `response_headers` · `network_requests` · `cookies` · `accessibility` · `console` · `content` · `ux` · site-level `robots_txt` · `sitemap` · `tls` · `transport` · `external_metrics` (opt-in)

All analyzers in Phase 2+ re-run against stored observations — **no re-crawl required**.

## Phase Roadmap

| Phase | Scope |
|---|---|
| **0** ✅ | Foundation: monorepo, DB, API, Worker |
| **1** ✅ | Crawler: Playwright, SSRF, URL dedup, extractors |
| **2** ✅ | Core analysis: SEO, UX, accessibility, content, performance rules; optional PageSpeed/CrUX |
| **3** ✅ | Cybersecurity: TLS, transport, headers, cookies, OWASP mapping, scope report |
| **4** ✅ | AI intelligence (evidence-only explanations, AIRun traces; needs own `SITEIQ_AI_API_KEY`) |
| 5 | E-commerce intelligence |
| 6 | GitHub developer agent |
| **7** ✅ | Validation + before/after comparison (fingerprint diff, verdict, warnings) |
| 8 | REST API + API keys (API exists; keys pending) |
| 9 | Browser extension / SDK |
| 10 | CI/CD + production hardening |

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
