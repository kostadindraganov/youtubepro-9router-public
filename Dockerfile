# syntax=docker/dockerfile:1
# Security-hardened image (YTPRO-SEC-20270102): current Node 24 base with
# OS packages upgraded, and no npm/corepack in the runtime image so the
# scanner no longer sees npm's bundled tar/pacote/sigstore/ip-address/
# http-cache-semantics copies. Coolify must use the Dockerfile build pack
# for this to take effect (railpack image is not controlled by this repo).
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5000
WORKDIR /app
RUN apt-get update \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY package.json package-lock.json ./
# Install production deps with a throwaway npm, then remove it again.
RUN --mount=type=bind,from=build,source=/usr/local/lib/node_modules/npm,target=/tmp/npm \
    node /tmp/npm/bin/npm-cli.js ci --omit=dev --no-audit --no-fund \
 && node /tmp/npm/bin/npm-cli.js cache clean --force || true
COPY --from=build /app/dist ./dist
USER node
EXPOSE 5000
CMD ["node", "dist/index.cjs"]
