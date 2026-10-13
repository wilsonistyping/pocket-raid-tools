# Pocket Raid Tools (PRT) production image (see docs/DEPLOY.md).
# The web app is built with Vite; the server runs its TS directly via tsx (packages/core is
# consumed as raw source, so tsx is required at runtime and dev deps stay installed).
FROM node:22-slim

WORKDIR /app

# Pin pnpm to the workspace's packageManager version (avoids corepack signature flakiness).
RUN npm install -g pnpm@11.9.0

# Manifests first so the install layer caches across source-only changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
RUN pnpm install --frozen-lockfile

COPY . .

# VITE_API_BASE is intentionally unset: the bundle uses same-origin relative API calls,
# and the server serves this dist. (.dockerignore excludes .env so no local value leaks in.)
RUN pnpm --filter @raid/web build

ENV NODE_ENV=production
EXPOSE 8787
# Run node directly with tsx as a loader rather than `pnpm --filter @raid/server start`: the pnpm
# and tsx CLI wrappers stay resident as two extra node processes (~200 MB), and Railway bills
# RAM by the minute. Same cwd the pnpm script used, so paths resolve identically.
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/index.ts"]
