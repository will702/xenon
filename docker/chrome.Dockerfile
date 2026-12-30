# The browser of an engagement: Chrome DevTools' own MCP server, at one version, and Chrome for
# Testing at one version. `xenon runner belt --get` builds this on the runner's machine, from these
# pins. In an engagement it runs caged, on the engagement's network, behind its proxy.
FROM node:24-slim

# What Chrome needs on Debian 12, and one font, so that a page's words show in a screenshot.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip fonts-liberation \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libcups2 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 \
      libgtk-3-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libx11-xcb1 libxcb1 libxcomposite1 \
      libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
 && rm -rf /var/lib/apt/lists/*

# Chrome for Testing, by the checksum of what was downloaded for each platform.
ARG CHROME=159.0.8154.112
ARG CHROME_AMD64_SHA256=6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb
ARG CHROME_ARM64_SHA256=e843c235a8544e90d5db31d8113d49b3cffc40e57e3701280791a455c2994b5d
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
      amd64) d=linux64; z=chrome-linux64.zip; s="$CHROME_AMD64_SHA256" ;; \
      arm64) d=linux-arm64; z=chrome-linux-arm64.zip; s="$CHROME_ARM64_SHA256" ;; \
      *) echo "Chrome for Testing is not built for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/chrome.zip "https://storage.googleapis.com/chrome-for-testing-public/$CHROME/$d/$z"; \
    echo "$s  /tmp/chrome.zip" | sha256sum -c - ; \
    unzip -q /tmp/chrome.zip -d /opt/chrome; \
    mv "/opt/chrome/${z%.zip}" /opt/chrome/chrome; \
    rm /tmp/chrome.zip

# The server, by the integrity its registry entry names: the tarball is checked before anything in it runs.
ADD https://registry.npmjs.org/chrome-devtools-mcp/-/chrome-devtools-mcp-1.17.0.tgz /tmp/chrome-devtools-mcp.tgz
RUN node -e 'const c=require("node:crypto"),f=require("node:fs");const h="sha512-"+c.createHash("sha512").update(f.readFileSync("/tmp/chrome-devtools-mcp.tgz")).digest("base64");if(h!==process.argv[1])throw Error("The tarball is not what the registry said it was.")' \
      sha512-ak40ip3Q5hp9U45Dta4nKM1rmG1PhKO66JoQvR1jCdfqK8m/HWPxEhXC9LZT4VVenAUkNjkfnYCjrisX53rHPg== \
 && npm install -g --ignore-scripts /tmp/chrome-devtools-mcp.tgz \
 && rm /tmp/chrome-devtools-mcp.tgz

# Nothing Chrome starts without is missing.
RUN ldd /opt/chrome/chrome/chrome | grep -q "not found" && { echo "Chrome is missing a library:"; ldd /opt/chrome/chrome/chrome | grep "not found"; exit 1; }; \
    /opt/chrome/chrome/chrome --version

# Whoever runs this image by hand runs it as nobody in particular, as the cage does.
USER 65532:65532
ENV HOME=/tmp CHROME_PATH=/opt/chrome/chrome/chrome
ENTRYPOINT ["chrome-devtools-mcp"]
