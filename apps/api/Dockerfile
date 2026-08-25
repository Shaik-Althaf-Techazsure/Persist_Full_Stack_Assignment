# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Build stage — installs dev dependencies and compiles TypeScript.
# ---------------------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app

# Copy manifests first so `npm ci` is cached until a dependency actually changes.
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci --workspace @sfs/api --include-workspace-root

COPY apps/api ./apps/api
RUN npm run build --workspace @sfs/api

# ---------------------------------------------------------------------------
# Production dependencies — a separate stage so build tooling never ships.
# ---------------------------------------------------------------------------
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci --omit=dev --workspace @sfs/api --include-workspace-root && npm cache clean --force
# npm workspaces hoist dependencies to the root, so a per-workspace
# node_modules only appears when there is a version conflict to resolve.
# Creating it unconditionally keeps the COPY below valid either way.
RUN mkdir -p /app/apps/api/node_modules

# ---------------------------------------------------------------------------
# Runtime
# ---------------------------------------------------------------------------
FROM node:22-alpine AS runtime
WORKDIR /app

# dumb-init reaps zombies and forwards SIGTERM, so graceful shutdown works.
RUN apk add --no-cache dumb-init

ENV NODE_ENV=production
ENV PORT=4400

COPY --from=deps  /app/node_modules            ./node_modules
COPY --from=deps  /app/apps/api/node_modules   ./apps/api/node_modules
COPY --from=build /app/apps/api/dist           ./apps/api/dist
COPY --from=build /app/apps/api/package.json   ./apps/api/package.json

# Local-driver uploads land here; mount a volume over it (or use the S3 driver).
RUN mkdir -p /app/apps/api/storage-data && chown -R node:node /app/apps/api/storage-data

# Never run as root.
USER node
WORKDIR /app/apps/api

EXPOSE 4400

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4400)+'/api/v1/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/index.js"]
