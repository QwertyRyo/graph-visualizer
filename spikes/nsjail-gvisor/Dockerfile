# Probe image: can jail.sh isolate a compile and a run inside gVisor?
# (Runs 1-3 used nsjail, which can't start under gVisor; see probe.sh.)
# Build:  docker build -t nsjail-probe .
FROM ubuntu:24.04

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      gcc libc6-dev util-linux mount coreutils hostname time \
      openjdk-21-jdk-headless \
    && (command -v setpriv || DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends setpriv) \
    && rm -rf /var/lib/apt/lists/*

# fail the build early if any tool jail.sh relies on is missing
RUN for tool in unshare setpriv prlimit mount chroot timeout env; do \
      command -v "$tool" >/dev/null || { echo "missing: $tool"; exit 1; }; \
    done

# the small test programs, compiled outside the jail
COPY programs/ /opt/probe/programs/
RUN set -e; cd /opt/probe/programs; \
    for source in *.c; do gcc -O1 -o "${source%.c}" "$source"; done

COPY jail.sh probe.sh /opt/probe/
RUN chmod +x /opt/probe/jail.sh /opt/probe/probe.sh

ENTRYPOINT ["/opt/probe/probe.sh"]
