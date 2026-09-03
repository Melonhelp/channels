# syntax=docker/dockerfile:1.7
# channels/app — consola superadmin de Melonhelp Channels (Next.js standalone).
# Los server components leen API_INTERNAL_URL en runtime, así que no se hornea
# ninguna URL de API en el bundle del cliente.

FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Next standalone bindea a $HOSTNAME — docker lo setea al id del contenedor, lo
# que rompe el port mapping. Bindeamos todas las interfaces explícitamente.
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
RUN addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build --chown=app:app /app/public ./public
USER app
# Dentro del contenedor escucha en 3000; el compose publica 3200:3000.
EXPOSE 3000
CMD ["node", "server.js"]
