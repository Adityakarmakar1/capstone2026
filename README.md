# SiteIQ — Scan. Understand. Fix. Validate.

A comprehensive website scanning and auditing platform that crawls sites, captures evidence, and (in later phases) analyzes for SEO, accessibility, performance, security, and UX issues.

## Quick Start

```bash
# 1. Install dependencies
pnpm install

# 2. Copy environment config
cp .env.example .env

# 3. Start infrastructure (MongoDB + Redis)
docker compose up -d mongo redis

# 4. Seed the dev user
pnpm db:seed

# 5. Start all services
pnpm dev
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
| `packages/shared` | Zod schemas, types, enums, config |
| `packages/crawler` | Playwright crawler, SSRF guard |
| `packages/db` | Mongoose models, seed scripts |
| `packages/analyzers` | Analyzer registry (Phase 2+) |
| `siteiq-fixtures` | Test sites with planted issues |

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start all apps in parallel |
| `pnpm dev:api` | Start API only |
| `pnpm dev:worker` | Start worker only |
| `pnpm dev:web` | Start web dashboard only |
| `pnpm test` | Run all tests |
| `pnpm docker:up` | Start everything via Docker |

## Phase Status

- [x] Phase 0 — Foundation
- [x] Phase 1 — Crawler
- [ ] Phase 2 — Analyzers
- [ ] Phase 3+ — Future phases
