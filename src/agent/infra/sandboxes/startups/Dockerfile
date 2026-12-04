FROM node:24-bookworm
WORKDIR /repo
COPY --chown=node:node . .
USER node
ENV RAKAZO_PROJECT_LOCAL=1 CONTENT_ENCRYPTION=off HOME=/tmp/home XDG_CACHE_HOME=/tmp/cache
# Bootstrap may access dependency registries; no secrets/build args/SSH mounts.
RUN npm ci --ignore-scripts --no-audit --no-fund
WORKDIR /repo/src/agent
RUN npm ci --ignore-scripts --no-audit --no-fund && npm run db:generate && node scripts/startups-bootstrap.mjs
# No dependency installation or downloads after sealing the image.
ENTRYPOINT ["/usr/bin/env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/tmp/home", "XDG_CACHE_HOME=/tmp/cache", "RAKAZO_PROJECT_LOCAL=1", "CONTENT_ENCRYPTION=off", "STARTUPS_EPHEMERAL=1", "LOG_LEVEL=off", "NODE_ENV=test", "node", "--import", "tsx", "scripts/verify-startups-isolated.ts"]
