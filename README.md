# SiteIQ — Scan. Understand. Fix. Validate.

[![CI](https://github.com/Adityakarmakar1/capstone2026/actions/workflows/ci.yml/badge.svg)](https://github.com/Adityakarmakar1/capstone2026/actions/workflows/ci.yml)

A comprehensive website scanning and auditing platform that crawls sites, captures evidence, and analyzes for SEO, accessibility, performance, security, UX, content, and e-commerce issues (48 rules; e-commerce checks only run when commerce is detected).

## Quick Start

```bash
# 1. Install dependencies
pnpm install

# 2. Copy environment config
cp .env.example .env

# 3. Start infrastructure (MongoDB + Redis)
docker compose up -d mongo redis

# 4. Start all services
pnpm dev

# 5. Open the dashboard and register — your first account adopts any
#    existing seeded dev-user projects/scans automatically.
```

Dashboard opens at **http://localhost:5173**  
API runs at **http://localhost:4000**  
API docs at **http://localhost:4000/openapi.json**

## Architecture

```
Browser → apps/web (React/Vite/Tailwind)
       → apps/api (Express, Zod validation, rate limits)
       → MongoDB (scan = queued) + BullMQ.enqueue

apps/worker (separate process)
       → claims job → packages/crawler (Playwright)
       → pages + page_observations (evidence)
       → scan status: queued → running → completed | failed | canceled
```

## Monorepo Structure

| Package | Description |
|---------|-------------|
| `apps/web` | React + Vite + Tailwind dashboard |
| `apps/api` | Express API server |
| `apps/worker` | BullMQ job runner |
| `apps/extension` | Chrome MV3 extension (quick checks + full scan) |
| `packages/sdk` | Typed TypeScript API client (`@siteiq/sdk`) |
| `packages/shared` | Zod schemas, types, enums, config |
| `packages/crawler` | Playwright crawler, SSRF guard |
| `packages/db` | Mongoose models, seed scripts |
| `packages/analyzers` | Deterministic analyzer rules, scoring, findings |
| `siteiq-fixtures` | Test sites with planted issues |

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start all apps in parallel |
| `pnpm dev:api` | Start API only |
| `pnpm dev:worker` | Start worker only |
| `pnpm dev:web` | Start web dashboard only |
| `pnpm test` | Run all tests (golden tests need MongoDB + Chromium; see below) |
| `pnpm typecheck` | Typecheck all packages + web |
| `pnpm build` | Build packages, API, worker, web, and extension |
| `pnpm quality-gate` | Scan quality gate for CI (see DEVELOPMENT.md) |
| `pnpm docker:up` | Start everything via Docker |

## Phase Status

- [x] Phase 0 — Foundation
- [x] Phase 1 — Crawler
- [x] Phase 2 — Core Website Analysis (SEO/UX/accessibility/content/performance rules; optional PageSpeed/CrUX metrics)
- [x] Phase 3 — Cybersecurity Engine (TLS, transport, headers, cookies, OWASP mapping, scope report)
- [x] Phase 7 — Validation + Before/After (fingerprint comparison of two completed scans: resolved/new/persisting/escalated, score deltas, comparability warnings, persisted history)
- [x] Phase 4 — AI intelligence (evidence-only finding explanations via OpenAI-compatible adapter, schema-validated, AIRun traces; live calls need your own `SITEIQ_AI_API_KEY` — see `.env.example`)
- [x] Phase 5 — E-commerce intelligence (commerce detection gating, product structured-data/price/availability/rating checks, trust/policy links, insecure checkout; non-commerce sites get no e-commerce findings or score category)
- [x] Phase 6 — GitHub developer agent (connect a repo read-only via GitHub API, deterministic repo checks, website-finding → candidate source mapping, downloadable patch proposals; no auto-commit/PR — proposals are human-reviewed diffs)
- [x] Phase 8 — REST API + API keys (email/password JWT auth, hashed scoped revocable API keys, idempotent scan creation)
- [x] Phase 9 — Browser extension / SDK (typed `@siteiq/sdk` client; Chrome MV3 extension with quick local checks + full current-tab scan; load unpacked — Web Store publishing not done)
- [x] Phase 10 — CI/CD + production hardening (GitHub Actions CI: typecheck/tests/build, golden tests on real MongoDB+Chromium, Docker image builds; scan quality gate; hardened health/shutdown/errors. CD deploy pending a hosting decision — the app currently runs locally)

## CI & quality gate

Every push/PR to `main` runs GitHub Actions (`.github/workflows/ci.yml`):
typecheck, unit/API tests, full build, golden fixture tests against real
MongoDB + Chromium, and Docker image builds for api/worker/web.

`scripts/quality-gate.mjs` gates a scan on deterministic thresholds
(overall/category scores, critical/high counts) using an API key — see
DEVELOPMENT.md. A manual workflow (`.github/workflows/quality-gate.yml`)
runs it against a reachable SiteIQ instance using repository secrets.
There is no CD deployment yet: hosting is parked and the app runs locally.
