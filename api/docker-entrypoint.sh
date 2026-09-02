#!/bin/sh
set -e

# Solo el proceso `api` migra (RUN_MIGRATIONS=1); el worker arranca directo.
if [ "$RUN_MIGRATIONS" = "1" ]; then
  if [ -d prisma/migrations ] && [ -n "$(ls -A prisma/migrations 2>/dev/null)" ]; then
    echo "[channels] prisma migrate deploy"
    npx prisma migrate deploy
  else
    echo "[channels] prisma db push (sin migraciones todavía)"
    npx prisma db push --skip-generate --accept-data-loss
  fi
  if [ "$SEED_ON_START" = "1" ]; then
    echo "[channels] seed (suscriptores de la suite)"
    npx tsx prisma/seed.ts || echo "[channels] seed omitido"
  fi
fi

exec "$@"
