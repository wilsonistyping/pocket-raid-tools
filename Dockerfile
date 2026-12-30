# Pocket Raid Tools (PRT) production image (see docs/DEPLOY.md).
FROM node:22-slim

WORKDIR /app

# Pin pnpm to the workspace's packageManager version (avoids corepack signature flakiness).
RUN npm install -g pnpm@11.9.0

# Manifests first so the install layer caches across source-only changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY patches patches
RUN pnpm install --frozen-lockfile

COPY . .

# Vite uses same-origin API calls. esbuild bundles the server and @raid/core,
# leaving packages such as better-sqlite3 for Node to load at runtime.
RUN pnpm build

ENV NODE_ENV=production
EXPOSE 8787
# Node receives shutdown signals directly. Keeping dist/ beside src/ preserves
# the repo-relative paths resolved by env.ts.
WORKDIR /app/apps/server
CMD ["node", "--enable-source-maps", "dist/index.js"]
