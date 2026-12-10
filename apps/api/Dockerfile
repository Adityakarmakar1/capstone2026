# SiteIQ API — production image (multi-arch: node:22-alpine supports arm64)
FROM node:22-alpine AS build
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
# db, crawler, analyzers), then the API. No `|| true`: a type error must
# fail the image build, not ship a broken container.
RUN pnpm --filter @siteiq/api run build \
 && pnpm --filter @siteiq/api deploy --prod /prod/api

FROM node:22-alpine AS prod
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /prod/api ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/health >/dev/null 2>&1 || exit 1
CMD ["node", "dist/index.js"]
