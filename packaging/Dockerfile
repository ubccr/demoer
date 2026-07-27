# Built by GoReleaser. The build context contains the prebuilt `demoer` binary
# plus the extra_files declared in .goreleaser.yaml (frontend, migrations, entrypoint).
#
# debian-slim (not scratch): the SEA is a dynamically linked glibc binary and the
# extracted better-sqlite3 addon needs libstdc++ at runtime.
FROM debian:bookworm-slim

# Set by buildx / GoReleaser dockers_v2; the prebuilt binary lives under this
# path in the build context (e.g. linux/amd64/demoer).
ARG TARGETPLATFORM

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY ${TARGETPLATFORM}/demoer /usr/bin/demoer
COPY frontend/dist /usr/share/demoer/frontend/dist
COPY backend/db/migrations /usr/share/demoer/migrations
COPY packaging/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/bin/demoer /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /var/lib/demoer/content

ENV BACKEND_PORT=3001 \
    DATABASE_URL=/var/lib/demoer/demoer.db \
    FRONTEND_DIST=/usr/share/demoer/frontend/dist \
    MIGRATIONS_DIR=/usr/share/demoer/migrations \
    CONTENT_DIR=/var/lib/demoer/content

# demoer stores its SQLite DB and tutorial content here.
VOLUME /var/lib/demoer
EXPOSE 3001

# demoer drives the Docker daemon to launch tutorial containers, so the host's
# Docker socket must be mounted at runtime:
#   docker run -p 3001:3001 -v /var/run/docker.sock:/var/run/docker.sock \
#     -v demoer-data:/var/lib/demoer -e BETTER_AUTH_SECRET=... demoer
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
