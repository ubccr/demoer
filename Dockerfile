# syntax=docker/dockerfile:1
#
# demoer image. Build from the repository root:
#   docker build -t demoer .
#
# Every stage starts from pnpm's official image, which has pnpm but no Node.js.
# `pnpm install` downloads the Node.js release each package pins in its
# package.json (`engines.runtime` for the backend, `devEngines.runtime` for the
# frontend) and checks it against the checksum in pnpm-lock.yaml. So the Node.js
# version is set in package.json and nowhere else.
#
# Keep PNPM_IMAGE in step with the `packageManager` field of both package.json
# files; when they differ, pnpm downloads the pinned version on every build.
ARG PNPM_IMAGE=ghcr.io/pnpm/pnpm:12.21.0
ARG DOCKER_CLI_IMAGE=docker:29.9.3-cli

# The Docker client and its plugins, as static binaries.
FROM ${DOCKER_CLI_IMAGE} AS docker-cli

# --- Frontend: the SPA the backend serves ------------------------------------
# Runs on the build machine's own architecture: the output is plain files.
FROM --platform=$BUILDPLATFORM ${PNPM_IMAGE} AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --store-dir /var/cache/pnpm --frozen-lockfile
# vite.config.ts aliases these two paths into the bundle (the shared compose
# lint rules, and the security guide shown in the editor).
COPY backend/compose-lint.ts /src/backend/compose-lint.ts
COPY docs/ /src/docs/
COPY frontend/ ./
RUN pnpm build

# --- Backend: bundle the TypeScript into one file ----------------------------
FROM --platform=$BUILDPLATFORM ${PNPM_IMAGE} AS backend
WORKDIR /src/backend
COPY backend/package.json backend/pnpm-lock.yaml backend/pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --store-dir /var/cache/pnpm --frozen-lockfile
COPY backend/ ./
RUN pnpm build

# --- Production dependencies, for the target platform ------------------------
# This is where Node.js itself and the native SQLite addon are fetched for the
# architecture the image will run on. There is no compiler here on purpose: if
# better-sqlite3 has no prebuilt addon for the pinned Node.js, the build fails
# rather than silently compiling one.
FROM ${PNPM_IMAGE} AS deps
ARG TARGETARCH
WORKDIR /app
COPY backend/package.json backend/pnpm-lock.yaml backend/pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-${TARGETARCH},target=/var/cache/pnpm \
    pnpm install --store-dir /var/cache/pnpm --prod --frozen-lockfile \
    && node_modules/.bin/node -e "require('better-sqlite3')(':memory:').close()"

# --- Runtime -----------------------------------------------------------------
FROM ${PNPM_IMAGE}

# demoer launches tutorials by running `docker compose` against the host's
# daemon, so the image needs the Docker client, the compose plugin, and buildx
# for tutorials that build their own image. No daemon is installed.
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose \
                       /usr/local/libexec/docker/cli-plugins/docker-buildx \
                       /usr/local/libexec/docker/cli-plugins/

WORKDIR /app
# package.json marks the bundle as an ES module; node_modules holds Node.js too.
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=backend /src/backend/dist ./dist
COPY backend/db/migrations ./db/migrations
COPY --from=frontend /src/frontend/dist ./frontend/dist
COPY --chmod=755 deploy/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# `demoer` on the PATH, so `demoer migrate` and `demoer import-content` work
# with `docker compose exec demoer ...`.
RUN printf '#!/bin/sh\nexec node /app/dist/index.js "$@"\n' > /usr/local/bin/demoer \
    && chmod +x /usr/local/bin/demoer \
    && mkdir -p /var/lib/demoer/data /var/lib/demoer/content

# The pinned Node.js is node_modules/.bin/node.
# NODE_ENV is deliberately not set: with NODE_ENV=production better-auth turns on
# its own rate limiter, which demoer replaces (see backend/index.ts).
ENV PATH=/app/node_modules/.bin:$PATH \
    BACKEND_PORT=3001 \
    DATABASE_URL=/var/lib/demoer/data/demoer.db \
    FRONTEND_DIST=/app/frontend/dist \
    MIGRATIONS_DIR=/app/db/migrations \
    CONTENT_DIR=/var/lib/demoer/content

VOLUME /var/lib/demoer/data
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://'+(process.env.BACKEND_HOST||'127.0.0.1')+':'+process.env.BACKEND_PORT+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
