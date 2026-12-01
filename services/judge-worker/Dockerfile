# judge-worker: claims jobs from Postgres and compiles and runs each one in nsjail.
# Build from the repository root:  docker build -f services/judge-worker/Dockerfile .
# Run it privileged on a cgroup v2 host (see infra/docker-compose.yml).

# ---- nsjail, from a pinned release
FROM ubuntu:24.04 AS nsjail
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      autoconf bison ca-certificates flex g++ gcc git libnl-route-3-dev libprotobuf-dev libtool make \
      pkg-config protobuf-compiler \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --branch 3.6 --depth 1 --recurse-submodules --shallow-submodules https://github.com/google/nsjail.git /nsjail \
    && make -C /nsjail -j"$(nproc)"

# ---- the worker's JavaScript, bundled with the shared code from src/
FROM node:24-bookworm-slim AS bundle
WORKDIR /repository
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src ./src
# the origins of the app and its sandbox site, shared with src/domain/sandbox
COPY sandbox/site.ts ./sandbox/site.ts
COPY services ./services
RUN node services/build.mjs judge-worker

# ---- runtime: the compilers, nsjail and Node
FROM ubuntu:24.04
# the -dev packages pull in the exact runtime libraries nsjail was linked against
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      g++ libnl-route-3-dev libprotobuf-dev openjdk-21-jdk-headless \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node:24-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=nsjail /nsjail/nsjail /usr/local/bin/nsjail

# helper libraries user code builds against: graph.h, and the judge package for Java
COPY services/judge-worker/lib /opt/judge/lib
RUN cd /opt/judge/lib \
    && mkdir classes \
    && javac -encoding UTF-8 -d classes judge/Graph.java judge/Trace.java judge/Harness.java \
    && jar --create --file graph.jar -C classes . \
    && rm -rf classes \
    && chmod -R a+rX /opt/judge/lib

COPY services/judge-worker/in-cgroup.sh services/judge-worker/entrypoint.sh /opt/judge/
COPY --from=bundle /repository/services/judge-worker/dist/index.cjs /opt/judge/worker.cjs
# shell scripts may arrive with Windows line endings
RUN sed -i 's/\r$//' /opt/judge/in-cgroup.sh /opt/judge/entrypoint.sh \
    && chmod 755 /opt/judge/in-cgroup.sh /opt/judge/entrypoint.sh \
    && mkdir -p /var/judge
# fail the build, not the first job, if a library nsjail needs is missing
RUN if ldd /usr/local/bin/nsjail | grep "not found"; then echo "nsjail is missing libraries"; exit 1; fi

ENTRYPOINT ["/opt/judge/entrypoint.sh"]
