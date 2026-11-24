# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
RUN npm install -g pnpm@12.8.1
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/ws-edge/package.json ./apps/ws-edge/package.json
COPY packages/callback-signature/package.json ./packages/callback-signature/package.json
COPY packages/telephony-common/package.json ./packages/telephony-common/package.json
RUN mkdir -p apps/ws-edge/node_modules packages/callback-signature/node_modules packages/telephony-common/node_modules \
 && pnpm install --frozen-lockfile --filter @gsm2sip-telephony/ws-edge...
COPY apps/ws-edge ./apps/ws-edge
COPY packages/callback-signature ./packages/callback-signature
COPY packages/telephony-common ./packages/telephony-common
RUN pnpm --filter @gsm2sip-telephony/ws-edge... build

FROM node:22-alpine AS runtime
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/ws-edge/node_modules ./apps/ws-edge/node_modules
COPY --from=build /repo/packages/callback-signature/node_modules ./packages/callback-signature/node_modules
COPY --from=build /repo/packages/telephony-common/node_modules ./packages/telephony-common/node_modules
COPY --from=build /repo/apps/ws-edge/package.json ./apps/ws-edge/package.json
COPY --from=build /repo/packages/callback-signature/package.json ./packages/callback-signature/package.json
COPY --from=build /repo/packages/telephony-common/package.json ./packages/telephony-common/package.json
COPY --from=build /repo/apps/ws-edge/dist ./apps/ws-edge/dist
COPY --from=build /repo/packages/callback-signature/dist ./packages/callback-signature/dist
COPY --from=build /repo/packages/telephony-common/dist ./packages/telephony-common/dist
WORKDIR /repo/apps/ws-edge
USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]
