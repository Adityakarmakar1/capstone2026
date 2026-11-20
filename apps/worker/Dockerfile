# Use official Playwright image for the worker (bundles Chromium)
FROM mcr.microsoft.com/playwright:v1.45.0-noble AS base
RUN npm install -g pnpm
WORKDIR /app

# ── Dependencies ─────────────────────────────────────────
FROM base AS deps
COPY pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/crawler/package.json ./packages/crawler/
COPY apps/worker/package.json ./apps/worker/
RUN pnpm install --frozen-lockfile

# ── Build ─────────────────────────────────────────────────
FROM deps AS build
COPY . .
RUN pnpm --filter @siteiq/shared run build || true
RUN pnpm --filter @siteiq/db run build || true
RUN pnpm --filter @siteiq/crawler run build || true
RUN pnpm --filter @siteiq/worker run build || true

# ── Production (non-root user) ────────────────────────────
FROM mcr.microsoft.com/playwright:v1.45.0-noble AS prod
RUN npm install -g pnpm
# Create non-root user
RUN groupadd -r siteiq && useradd -r -g siteiq -u 1001 siteiq
WORKDIR /app
COPY --from=build /app .
USER siteiq
CMD ["node", "apps/worker/dist/index.js"]
