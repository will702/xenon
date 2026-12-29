# REA, the reverse engineering agent's tools, with Ghidra behind them: what a program is made of,
# read without running it. `xenon runner belt --get` builds this on the runner's machine, for Linux
# x64 only, as Ghidra's decompiler is built for Linux x64 and Windows and nothing else.
FROM --platform=linux/amd64 eclipse-temurin:25-jdk AS jdk
FROM --platform=linux/amd64 node:24-slim

# Ghidra 12.2 asks for a full JDK of 25 or newer. From a stage of the same platform: copied straight
# from an image, it would be the build machine's.
COPY --from=jdk /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH=/opt/java/openjdk/bin:$PATH

# REA starts processes and checks they are its own: on Linux that takes ps.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip procps \
 && rm -rf /var/lib/apt/lists/*

# Ghidra 12.2, by the checksum of its release.
ADD --checksum=sha256:2c2cd776db3c1f6a097ba418922378ac3649cadd5e844a6f5f088ae628a7be67 \
    https://github.com/NationalSecurityAgency/ghidra/releases/download/Ghidra_12.2_build/ghidra_12.2_PUBLIC_20261016.zip /tmp/ghidra.zip
RUN unzip -q /tmp/ghidra.zip -d /opt && mv /opt/ghidra_12.2_PUBLIC /opt/ghidra && rm /tmp/ghidra.zip
ENV GHIDRA_INSTALL_DIR=/opt/ghidra

# rea-agents 7.2.0, by the integrity its registry entry names: the tarball is checked before anything in it runs.
ADD https://registry.npmjs.org/rea-agents/-/rea-agents-7.2.0.tgz /tmp/rea-agents.tgz
RUN node -e 'const c=require("node:crypto"),f=require("node:fs");const h="sha512-"+c.createHash("sha512").update(f.readFileSync("/tmp/rea-agents.tgz")).digest("base64");if(h!==process.argv[1])throw Error("The tarball is not what the registry said it was.")' \
      sha512-cI5q3PhNHIhvpKtY3tqkIDcdfo79S2gcM3xtzzkkz1YYqEyfk7uvu20niLCqvMqyS4Eel03cEfxzg3xj8Ku4pg== \
 && npm install -g --ignore-scripts /tmp/rea-agents.tgz \
 && rm /tmp/rea-agents.tgz

# Ghidra keeps projects and its own settings where it is told to, and nothing here is kept.
ENV HOME=/tmp XDG_CONFIG_HOME=/tmp/.config
USER 65532:65532
ENTRYPOINT ["rea"]
