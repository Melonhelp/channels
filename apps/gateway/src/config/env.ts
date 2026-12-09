import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === '1' || v === 'true');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4200),
  PUBLIC_URL: z.string().url().default('http://localhost:4200'),
  APP_URL: z.string().url().default('http://localhost:3200'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  // bullmq (prod, Redis ≥ 5) | memory (dev/tests sin Redis; los jobs viven en el proceso)
  QUEUE_DRIVER: z.enum(['bullmq', 'memory']).default('bullmq'),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'TOKEN_ENCRYPTION_KEY debe ser 32 bytes en hex (64 chars)')
    .optional(),
  WORKER_INLINE: bool,

  // Login de la consola. `password`: un usuario administrador definido por env
  // (ADMIN_EMAIL + ADMIN_PASSWORD) y una sesión firmada con SESSION_SECRET.
  // `sso`: un JWT emitido por tu proveedor de identidad, verificado con su JWKS.
  // `dev`: sin login (igual que DEV_AUTH=1); nunca aplica en producción.
  AUTH_MODE: z.enum(['password', 'sso', 'dev']).default('password'),
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(12, 'ADMIN_PASSWORD debe tener al menos 12 caracteres').optional(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET debe tener al menos 32 caracteres').optional(),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),
  SSO_JWKS_URL: z.string().url().default('http://localhost:8005/.well-known/jwks.json'),
  JWT_ISSUER: z.string().default('melonhelp-channels'),
  JWT_AUDIENCE: z.string().default('melonhelp-channels'),
  SESSION_COOKIE: z.string().default('mh_session'),
  DEV_AUTH: bool,
  PLATFORM_ADMIN_EMAILS: z.string().default(''),

  // Providers
  KAPSO_API_URL: z.string().url().default('https://api.kapso.ai'),
  KAPSO_API_KEY: z.string().optional(),
  KAPSO_WEBHOOK_SECRET: z.string().optional(),

  EVOLUTION_API_URL: z.string().url().optional(),
  EVOLUTION_API_KEY: z.string().optional(),
  EVOLUTION_WEBHOOK_TOKEN: z.string().optional(),

  INSTAGRAM_APP_ID: z.string().optional(),
  INSTAGRAM_APP_SECRET: z.string().optional(),
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  INSTAGRAM_REDIRECT_URI: z.string().url().optional(),

  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  SLACK_SIGNING_SECRET: z.string().optional(),

  EMAIL_INBOUND_DOMAIN: z.string().default('inbox.example.com'),
  RESEND_API_KEY: z.string().optional(),
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  EMAIL_FROM_NAME: z.string().default('Melonhelp'),

  FAKE_PROVIDERS: bool,
  // ~3 días con backoff min(2^n × 5s, 6h) — igual que Stripe/Standard Webhooks.
  DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(14),
  /// Fallos consecutivos que auto-pausan el webhook de un suscriptor.
  WEBHOOK_FAIL_STREAK_MAX: z.coerce.number().int().min(1).max(1000).default(10),

  // Media store: copia local de los adjuntos con URL efímera (Instagram).
  MEDIA_STORE: z.enum(['disk', 'none']).default('disk'),
  MEDIA_DIR: z.string().default('./data/media'),

  /// Días que se conservan payloads de eventos, `raw` de entrantes y salientes.
  RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),

  /// Cuánto antes del cierre de la ventana de 24h se emite conversation.window_expiring.
  WINDOW_EXPIRING_LEAD_MS: z.coerce.number().int().min(60_000).default(2 * 60 * 60 * 1000),

  // Telemetría anónima: un reporte diario con la versión y conteos, sin
  // contenido. Se apaga con CHANNELS_TELEMETRY=0 o DO_NOT_TRACK=1.
  // Ver docs/TELEMETRY.md.
  CHANNELS_TELEMETRY: z.string().default('1'),
  DO_NOT_TRACK: bool,
  TELEMETRY_URL: z.string().url().default('https://telemetry.melonhelp.com'),
});

/**
 * Valores de prueba que se usan cuando FAKE_PROVIDERS=1 y no estamos en
 * producción, para que `pnpm demo`, el E2E y un `.env` recién copiado funcionen
 * sin configurar nada a mano. Son públicos: nunca sirven fuera del modo fake.
 */
export const FAKE_PROVIDER_DEFAULTS = {
  TOKEN_ENCRYPTION_KEY: '00000000000000000000000000000000000000000000000000000000000000ff',
  KAPSO_API_KEY: 'fake-kapso-api-key',
  KAPSO_WEBHOOK_SECRET: 'fake-kapso-webhook-secret',
  INSTAGRAM_APP_ID: 'fake-instagram-app',
  INSTAGRAM_APP_SECRET: 'fake-instagram-app-secret',
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: 'fake-instagram-verify-token',
  SLACK_CLIENT_ID: 'fake-slack-client-id',
  SLACK_CLIENT_SECRET: 'fake-slack-client-secret',
  SLACK_SIGNING_SECRET: 'fake-slack-signing-secret',
  RESEND_API_KEY: 're_fake',
  RESEND_WEBHOOK_SECRET: 'whsec_ZmFrZS1yZXNlbmQtd2ViaG9vay1zZWNyZXQ=',
} as const;

export type Env = z.infer<typeof EnvSchema> & {
  isProd: boolean;
  devAuth: boolean;
  telemetry: boolean;
  platformAdminEmails: string[];
};

let cached: Env | undefined;

/** Env validado y cacheado. Falla temprano (al primer uso) si falta algo crítico. */
export function loadEnv(): Env {
  if (cached) return cached;
  // Variables vacías (`FOO=`) cuentan como no seteadas: un .env copiado del
  // example no debe fallar por URLs opcionales en blanco.
  const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = EnvSchema.safeParse(raw);
  if (!parsed.success) {
    // eslint-disable-next-line no-console
    console.error('[channels] Invalid environment variables:', parsed.error.flatten().fieldErrors);
    throw new Error('Invalid environment variables');
  }
  const e = parsed.data;
  if (e.FAKE_PROVIDERS && e.NODE_ENV !== 'production') {
    const filled: string[] = [];
    for (const [k, v] of Object.entries(FAKE_PROVIDER_DEFAULTS) as [keyof typeof FAKE_PROVIDER_DEFAULTS, string][]) {
      if (!e[k]) {
        (e as Record<string, unknown>)[k] = v;
        filled.push(k);
      }
    }
    if (filled.length && e.NODE_ENV !== 'test') {
      // eslint-disable-next-line no-console
      console.warn(`[channels] FAKE_PROVIDERS=1: using test values for ${filled.join(', ')}`);
    }
  }
  cached = {
    ...e,
    PUBLIC_URL: e.PUBLIC_URL.replace(/\/+$/, ''),
    APP_URL: e.APP_URL.replace(/\/+$/, ''),
    isProd: e.NODE_ENV === 'production',
    // DEV_AUTH nunca en producción, pase lo que pase en el .env.
    devAuth: e.NODE_ENV !== 'production' && (e.DEV_AUTH || e.AUTH_MODE === 'dev'),
    telemetry:
      e.NODE_ENV !== 'test' &&
      !e.DO_NOT_TRACK &&
      !['0', 'false', 'off', 'no'].includes(e.CHANNELS_TELEMETRY.trim().toLowerCase()),
    TELEMETRY_URL: e.TELEMETRY_URL.replace(/\/+$/, ''),
    // En modo password el administrador definido por env es superadmin.
    platformAdminEmails: [
      ...e.PLATFORM_ADMIN_EMAILS.split(','),
      ...(e.AUTH_MODE === 'password' && e.ADMIN_EMAIL ? [e.ADMIN_EMAIL] : []),
    ]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  };
  return cached;
}

/** Solo para tests: fuerza a releer process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
