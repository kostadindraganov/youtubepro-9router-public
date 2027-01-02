# syntax=docker/dockerfile:1
# Security (YTPRO-SEC-20270102): pinned current Node base, OS packages
# upgraded at build time, and the runtime image ships without npm/yarn/
# corepack. That removes the npm-bundled tar/pacote/sigstore/
# http-cache-semantics/ip-address copies (and any Go stdlib tooling) from
# the deployed image instead of shipping vulnerable package-manager code.
FROM node:24-alpine AS build
WORKDIR /app
RUN apk upgrade --no-cache && npm install -g npm@latest
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-alpine AS runtime
ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app
RUN apk upgrade --no-cache && apk add --no-cache curl \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /app/dist ./dist
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/package.json ./package.json
USER app
EXPOSE 5000
CMD ["node", "dist/index.cjs"]
