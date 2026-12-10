# SiteIQ worker — the prod stage uses the official Playwright image
# (bundles Chromium + system deps; arm64 variants exist for Oracle A1).
# The build stage deliberately uses plain Node 22 (glibc, like the prod
# image) instead of the Playwright image: that image ships a newer Node
# major than CI/the other images, and the build needs no browsers.
FROM node:22-slim AS build
ENV CI=true
# Pinned to match "packageManager" in the root package.json. Installed
# via npm rather than corepack (not bundled in every Node image).
RUN npm install -g pnpm@9.15.9
WORKDIR /app

# Dependencies layer: every workspace manifest must be present or
# `pnpm install --frozen-lockfile` cannot resolve the workspace.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/extension/package.json apps/extension/
COPY apps/worker/package.json apps/worker/
COPY packages/analyzers/package.json packages/analyzers/
COPY packages/crawler/package.json packages/crawler/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY siteiq-fixtures/package.json siteiq-fixtures/
RUN pnpm install --frozen-lockfile

COPY . .
# `tsc --build` builds the referenced workspace packages first (shared,
# db, crawler, analyzers), then the worker. No `|| true`: a type error
# must fail the image build, not ship a broken container.
RUN pnpm --filter @siteiq/worker run build \
 && pnpm --filter @siteiq/worker deploy --prod /prod/worker

FROM mcr.microsoft.com/playwright:v1.64.1-noble AS prod
ENV NODE_ENV=production HOME=/home/pwuser
# The Playwright image already ships a non-root user, pwuser (uid/gid
# 1001) — creating another user with uid 1001 fails the build
# ("UID 1001 is not unique"), so run as pwuser.
WORKDIR /app
COPY --from=build --chown=pwuser:pwuser /prod/worker ./
USER pwuser
# No HTTP port: the worker only consumes the BullMQ queue. Liveness is
# visible via `docker compose logs worker` and scan progress in the UI.
CMD ["node", "dist/index.js"]
