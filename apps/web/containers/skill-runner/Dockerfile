# The image every skill script first runs in. It has Node.js, Python 3, and
# a small fixed set of Python packages. A script that needs anything else, the
# network, or the user's files fails here, and the runner tells the agent why
# so it can run the script on the user's machine instead.
# The container starts with no network access, and each script runs as the
# unprivileged "runner" user under per-process limits set by the Worker, with
# network.so preloaded to record and refuse each attempt to reach the network.
# tini runs as PID 1 so the background processes a script leaves, which
# clean.sh kills before and after each run, are reaped instead of piling up
# as zombies.
FROM mirror.gcr.io/library/node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS network

RUN apt-get update \
  && apt-get install -y --no-install-recommends gcc libc6-dev \
  && rm -rf /var/lib/apt/lists/*
COPY network.c /src/network.c
RUN gcc -O2 -Wall -Wextra -Werror -shared -fPIC -o /src/network.so /src/network.c -ldl

FROM mirror.gcr.io/library/node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    procps \
    python3 \
    python3-jinja2 \
    python3-markdown \
    python3-yaml \
    tini \
  && rm -rf /var/lib/apt/lists/*

RUN useradd --system --no-create-home --shell /usr/sbin/nologin runner \
  && mkdir -p /skills /work /opt/skill-runner \
  && chmod 0755 /skills \
  && chmod 0711 /work

COPY unpack.py collect.py clean.sh /opt/skill-runner/
COPY --from=network /src/network.so /opt/skill-runner/network.so

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
