# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
RUN npm install -g pnpm@12.8.1

# Compile the control API and its workspace dependencies.
FROM base AS build
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY packages/database/package.json ./packages/database/package.json
RUN mkdir -p apps/api/node_modules packages/database/node_modules \
 && pnpm install --frozen-lockfile --filter @gsm2sip-telephony/api...
COPY apps/api ./apps/api
COPY packages/database ./packages/database
RUN pnpm --filter @gsm2sip-telephony/api... build

# Image used by the `api-test` compose service (dev deps + source + tests).
FROM build AS test
WORKDIR /repo/apps/api

# Production-only dependencies.
FROM base AS prod-deps
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY packages/database/package.json ./packages/database/package.json
RUN mkdir -p apps/api/node_modules packages/database/node_modules \
 && pnpm install --frozen-lockfile --prod --filter @gsm2sip-telephony/api...

FROM node:22-alpine AS runtime
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=prod-deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=prod-deps /repo/packages/database/node_modules ./packages/database/node_modules
COPY --from=prod-deps /repo/apps/api/package.json ./apps/api/package.json
COPY --from=prod-deps /repo/packages/database/package.json ./packages/database/package.json
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY --from=build /repo/packages/database/dist ./packages/database/dist
COPY --from=build /repo/packages/database/migrations ./packages/database/migrations
WORKDIR /repo/apps/api
EXPOSE 3080
CMD ["node", "dist/main.js"]
