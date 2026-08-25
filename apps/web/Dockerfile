# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Build — compiles the app into a self-contained standalone bundle.
# ---------------------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app

# Manifests first, so `npm ci` stays cached until a dependency actually changes.
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci --workspace @sfs/web --include-workspace-root

COPY apps/web ./apps/web

# Baked into the client bundle at build time, so it must be supplied here
# rather than at runtime. Only affects client-side pre-checks; the API remains
# authoritative, and the app also fetches /uploads/constraints on load.
ARG MAX_FILE_SIZE_BYTES=209715200
ENV MAX_FILE_SIZE_BYTES=$MAX_FILE_SIZE_BYTES

# Path prefix when the app is not served from the domain root. Next.js bakes
# basePath into every route, asset URL and link at build time, so this cannot
# be supplied at runtime — changing it means rebuilding the image.
ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=$NEXT_PUBLIC_BASE_PATH

# Next.js freezes rewrite destinations into the routes manifest at build time,
# so the API address has to be known here. Supplying it only as a runtime
# environment variable silently leaves the default in place, and every
# /api/v1 request 500s with ECONNREFUSED.
ARG API_ORIGIN="http://localhost:4400"
ENV API_ORIGIN=$API_ORIGIN

RUN npm run build --workspace @sfs/web

# ---------------------------------------------------------------------------
# Runtime — `output: standalone` means no node_modules install is needed here.
# ---------------------------------------------------------------------------
FROM node:22-alpine AS runtime
WORKDIR /app

# dumb-init reaps zombies and forwards SIGTERM, so shutdown is graceful.
RUN apk add --no-cache dumb-init

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# ENV does not cross stage boundaries, so the base path has to be redeclared
# here. The value is already compiled into the bundle; this copy exists so the
# healthcheck below knows which path the app actually answers on.
ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=$NEXT_PUBLIC_BASE_PATH

# The standalone bundle carries its own minimal node_modules; `static` and
# `public` are not included in it and must be copied alongside.
# In a workspace the standalone bundle lands under the workspace directory and
# already mirrors the monorepo layout inside itself (apps/web/server.js plus a
# minimal node_modules at its root), so it is copied to /app wholesale.
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static

USER node
EXPOSE 3000

# The probe must include the base path: with `basePath` set, Next.js does not
# serve the unprefixed route at all, so a check against '/login' would report
# the container unhealthy forever.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const b=process.env.NEXT_PUBLIC_BASE_PATH||'';fetch('http://127.0.0.1:'+(process.env.PORT||3000)+b+'/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "apps/web/server.js"]
