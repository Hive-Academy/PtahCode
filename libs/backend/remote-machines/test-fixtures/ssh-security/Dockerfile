FROM debian:bullseye-slim AS legacy-client
RUN apt-get update \
    && apt-get install --no-install-recommends -y openssh-client \
    && rm -rf /var/lib/apt/lists/*

FROM debian:bookworm-slim AS ssh-fixture
RUN apt-get update \
    && apt-get install --no-install-recommends -y openssh-server nodejs sudo \
    && rm -rf /var/lib/apt/lists/*
COPY --chown=0:0 --chmod=0755 apps/ptah-electron/worker-host/ptah-tunnel-key \
    apps/ptah-electron/worker-host/tunnel-key-core.cjs /opt/Ptah/resources/bin/
COPY --chown=0:0 --chmod=0755 libs/backend/remote-machines/test-fixtures/ssh-security/fixture-entrypoint.sh /usr/local/bin/fixture-entrypoint
RUN printf '%s\n' '#!/bin/sh' '[ "${ELECTRON_RUN_AS_NODE:-}" = 1 ] || exit 64' 'exec /usr/bin/node "$@"' > /opt/Ptah/ptah-desktop \
    && chmod 0755 /opt/Ptah/ptah-desktop
ENTRYPOINT ["/usr/local/bin/fixture-entrypoint"]
