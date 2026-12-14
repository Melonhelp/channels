# syntax=docker/dockerfile:1.7
# Gateway: Express + Prisma (MySQL) + BullMQ. The same image runs the api and
# the worker (different CMD in docker-compose.yml).
#
# Build from the repo root, it is a pnpm workspace:
#   docker build -f apps/gateway/Dockerfile .

FROM node:24-alpine AS base
RUN apk add --no-cache openssl libc6-compat \
  && corepack enable \
  && corepack prepare pnpm@9.15.9 --activate
WORKDIR /repo

# Download every package in the lockfile first, so this layer stays cached
# until pnpm-lock.yaml changes.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

FROM deps AS build
COPY . .
RUN pnpm install --offline --frozen-lockfile --filter @melonhelp/channels-gateway
WORKDIR /repo/apps/gateway
RUN pnpm exec prisma generate && pnpm build
# `pnpm deploy` copies the gateway with only its own dependencies (the
# workspace has the console's too). dist is gitignored, so it goes in by hand,
# and the Prisma client is generated again inside the copy.
WORKDIR /repo
RUN pnpm --filter @melonhelp/channels-gateway deploy --offline /out \
  && cp -r apps/gateway/dist /out/dist \
  && cd /out && ./node_modules/.bin/prisma generate \
  && sed 's/\r$//' /repo/apps/gateway/docker-entrypoint.sh > /out/entrypoint.sh \
  && chmod 755 /out/entrypoint.sh

FROM node:24-alpine AS runtime
RUN apk add --no-cache openssl libc6-compat
ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false
RUN addgroup -S app && adduser -S app -G app
WORKDIR /app
# Dev dependencies stay in: the entrypoint runs `prisma migrate deploy` and the
# seed runs with tsx.
COPY --from=build --chown=app:app /out ./
USER app
EXPOSE 4200
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["node", "dist/index.js"]
