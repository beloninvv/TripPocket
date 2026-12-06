# Backup/restore helper image: PostgreSQL client tools plus a pinned restic.
# The restic binary is copied from the official static image; the base remains
# the PostgreSQL 16 image so pg_dump/pg_restore versions match the server.
ARG POSTGRES_IMAGE=postgres:16.16-bookworm
ARG RESTIC_IMAGE=restic/restic:0.20.0

FROM ${RESTIC_IMAGE} AS restic

FROM ${POSTGRES_IMAGE}

COPY --from=restic /usr/bin/restic /usr/local/bin/restic
COPY entrypoint.sh backup.sh prune.sh restore-data.sh ops-check.sh /usr/local/bin/

RUN apt-get update \
    && apt-get install -y --no-install-recommends jq ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && chmod 0755 /usr/local/bin/entrypoint.sh \
      /usr/local/bin/backup.sh \
      /usr/local/bin/prune.sh \
      /usr/local/bin/restore-data.sh \
      /usr/local/bin/ops-check.sh \
    && restic version \
    && pg_dump --version

USER 999:999
WORKDIR /backup
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["backup"]
