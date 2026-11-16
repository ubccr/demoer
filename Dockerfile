# syntax=docker/dockerfile:1

# Must match `packageManager` in both package.json files, or pnpm downloads the pinned version on every build.
ARG PNPM_IMAGE=ghcr.io/pnpm/pnpm:12.21.0
ARG DOCKER_CLI_IMAGE=docker:29.9.3-cli

FROM ${DOCKER_CLI_IMAGE} AS docker-cli

# BUILDPLATFORM: the output is the same for every architecture.
FROM --platform=$BUILDPLATFORM ${PNPM_IMAGE} AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --store-dir /var/cache/pnpm --frozen-lockfile
# vite.config.ts aliases these two paths from outside frontend/.
COPY backend/compose-lint.ts /src/backend/compose-lint.ts
COPY docs/ /src/docs/
COPY frontend/ ./
RUN pnpm build

FROM --platform=$BUILDPLATFORM ${PNPM_IMAGE} AS backend
WORKDIR /src/backend
COPY backend/package.json backend/pnpm-lock.yaml backend/pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --store-dir /var/cache/pnpm --frozen-lockfile
COPY backend/ ./
RUN pnpm build

# The base image has no Node.js: this install downloads the version pinned in package.json. No compiler on purpose, so a missing better-sqlite3 prebuild fails the build here.
FROM ${PNPM_IMAGE} AS deps
ARG TARGETARCH
WORKDIR /app
COPY backend/package.json backend/pnpm-lock.yaml backend/pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-${TARGETARCH},target=/var/cache/pnpm \
    pnpm install --store-dir /var/cache/pnpm --prod --frozen-lockfile \
    && node_modules/.bin/node -e "require('better-sqlite3')(':memory:').close()"

FROM ${PNPM_IMAGE}

# buildx is for tutorials whose compose file has a `build:` section.
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose \
                       /usr/local/libexec/docker/cli-plugins/docker-buildx \
                       /usr/local/libexec/docker/cli-plugins/

WORKDIR /app
# package.json is what marks dist/index.js as an ES module.
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=backend /src/backend/dist ./dist
COPY backend/db/migrations ./db/migrations
COPY --from=frontend /src/frontend/dist ./frontend/dist
COPY --chmod=755 deploy/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN printf '#!/bin/sh\nexec node /app/dist/index.js "$@"\n' > /usr/local/bin/demoer \
    && chmod +x /usr/local/bin/demoer \
    && mkdir -p /var/lib/demoer/data /var/lib/demoer/content

# node_modules/.bin holds the pinned Node.js. NODE_ENV stays unset: "production" turns on better-auth's rate limiter, which demoer replaces.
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
