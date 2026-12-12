# syntax=docker/dockerfile:1
# MediCore backend (Express + Prisma). Targets: build, migrate (one-shot), runtime (API / worker).
FROM node:22-bookworm-slim AS base
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
# The npm 10.x bundled with the node:22 image vendors cross-spawn 7.0.6 (CVE-2026-137199, CRITICAL).
# npm 11.21.3 no longer vendors it; pinned for reproducible builds (used by deps/build/migrate stages).
RUN npm install -g npm@11.21.3 && npm cache clean --force

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY . .
RUN npx prisma generate && npm run build

# One-shot migration/seed image (contains the Prisma CLI and tsx). Seeding is opt-in and the seed
# script itself refuses non-local / managed-cloud (e.g. Neon) databases.
FROM build AS migrate
RUN chown -R node:node /app
USER 1000:1000
CMD ["sh", "-c", "npx prisma migrate deploy && if [ \"$SEED_ON_START\" = \"true\" ]; then npx tsx prisma/seed.ts; fi"]

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# The API/worker only need `node`: remove package-manager CLIs from the final image (smaller attack surface).
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /root/.npm
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/dist ./dist
USER 1000:1000
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/server.js"]
