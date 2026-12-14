# syntax=docker/dockerfile:1.7
# Console: Next.js standalone. Server components read API_INTERNAL_URL at
# runtime, so no API URL is baked into the client bundle.
#
# Build from the repo root, it is a pnpm workspace:
#   docker build -f apps/console/Dockerfile .

FROM node:24-alpine AS base
RUN apk add --no-cache libc6-compat \
  && corepack enable \
  && corepack prepare pnpm@9.15.9 --activate
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

FROM deps AS build
COPY . .
RUN pnpm install --offline --frozen-lockfile --filter @melonhelp/channels-console
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @melonhelp/channels-console build

# In a workspace, Next writes the standalone server under apps/console/ inside
# .next/standalone, next to the node_modules it traced.
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
RUN addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /repo/apps/console/.next/standalone ./
COPY --from=build --chown=app:app /repo/apps/console/.next/static ./apps/console/.next/static
COPY --from=build --chown=app:app /repo/apps/console/public ./apps/console/public
USER app
# Listens on 3000 inside the container; docker-compose.yml publishes 3200.
EXPOSE 3000
CMD ["node", "apps/console/server.js"]
