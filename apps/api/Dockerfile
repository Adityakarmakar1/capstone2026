FROM node:22-alpine AS base
RUN npm install -g pnpm
WORKDIR /app

# ── Dependencies ─────────────────────────────────────────
FROM base AS deps
COPY pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/crawler/package.json ./packages/crawler/
COPY apps/api/package.json ./apps/api/
RUN pnpm install --frozen-lockfile

# ── Build ─────────────────────────────────────────────────
FROM deps AS build
COPY . .
RUN pnpm --filter @siteiq/shared run build || true
RUN pnpm --filter @siteiq/db run build || true
RUN pnpm --filter @siteiq/crawler run build || true
RUN pnpm --filter @siteiq/api run build || true

# ── Production ────────────────────────────────────────────
FROM node:22-alpine AS prod
RUN npm install -g pnpm
WORKDIR /app
COPY --from=build /app .
EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]
