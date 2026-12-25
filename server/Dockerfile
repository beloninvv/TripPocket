# syntax=docker/dockerfile:1.7

# Reproducible multi-stage build. The build context is the repository root so
# the root .dockerignore keeps personal data, web bundles and local secrets out
# of the image. Build:
#   docker build -f server/Dockerfile -t trippocket-server:local .
#
# The pinned Node line is 22.x LTS (minimum supported by package.json is
# 22.12). Bump the patch deliberately and rebuild both stages together.

ARG NODE_IMAGE=node:22.23.5-bookworm-slim

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
WORKDIR /app
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
RUN npm run build \
    && npm prune --omit=dev \
    && test ! -d node_modules/tsx \
    && test -f dist/index.js \
    && test -f dist/db/migrate-cli.js \
    && test -f dist/cli/admin.js

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
ENV ENV_FILE=/dev/null
WORKDIR /app

# Dedicated unprivileged runtime account. Never use the node image's default
# user id assumptions or run as root.
RUN groupadd --system --gid 10001 trippocket \
    && useradd --system --uid 10001 --gid trippocket \
       --home-dir /app --shell /usr/sbin/nologin trippocket \
    && mkdir -p /app \
    && chown -R root:root /app

COPY --from=build --chown=root:root /app/package.json /app/package-lock.json ./
COPY --from=build --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist
COPY --chown=root:root server/migrations ./migrations

# The migration CLI resolves ../../migrations relative to dist/db/migrate.js.
RUN test -d /app/migrations \
    && test -f /app/migrations/007_sync_protection.sql \
    && test -f /app/migrations/010_fund_archive.sql \
    && test -f /app/migrations/011_product_metrics.sql \
    && test -f /app/dist/index.js

USER 10001:10001
EXPOSE 8787
STOPSIGNAL SIGTERM

# Liveness only: no database round trip in the container health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node"]
CMD ["dist/index.js"]
