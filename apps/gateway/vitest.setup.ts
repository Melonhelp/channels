// Env determinista para los tests (se carga antes de importar cualquier módulo).
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'mysql://root:@localhost:3306/melon_channels_test';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.PUBLIC_URL ??= 'http://localhost:4200';
process.env.APP_URL ??= 'http://localhost:3200';
process.env.TOKEN_ENCRYPTION_KEY ??= '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.FAKE_PROVIDERS ??= '1';
process.env.KAPSO_WEBHOOK_SECRET ??= 'test-kapso-webhook-secret';
process.env.INSTAGRAM_APP_ID ??= 'ig-app';
process.env.INSTAGRAM_APP_SECRET ??= 'ig-secret';
process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN ??= 'ig-verify-token-0123456789';
process.env.SLACK_SIGNING_SECRET ??= 'slack-signing-secret';
process.env.RESEND_WEBHOOK_SECRET ??= 'whsec_dGVzdC1zZWNyZXQ=';
process.env.EMAIL_INBOUND_DOMAIN ??= 'inbox.test.local';
