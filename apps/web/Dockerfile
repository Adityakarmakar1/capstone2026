# SiteIQ web dashboard — static build served by nginx.
# VITE_API_BASE_URL is a build-time value. Empty (default) means the
# browser calls /api/v1/... on the same origin, so a reverse proxy in
# front of this container must route /api to the API service. Local
# `pnpm dev` is unaffected: Vite proxies /api to localhost:4000.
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
ARG VITE_API_BASE_URL=""
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN pnpm --filter @siteiq/web run build

FROM nginx:alpine AS prod
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null 2>&1 || exit 1
CMD ["nginx", "-g", "daemon off;"]
