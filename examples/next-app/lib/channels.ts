import { Channels } from '@melonhelp/channels-sdk';

/**
 * One client for the whole app. This module is imported only from server
 * components, server actions and route handlers — the `chk_…` key must never
 * be bundled into the browser.
 */
export const channels = new Channels({
  apiKey: requiredEnv('CHANNELS_API_KEY'),
  baseUrl: process.env.CHANNELS_API_URL,
});

/** The tenant we are connecting accounts for. In a real app: your session. */
export const customer = {
  ref: process.env.DEMO_CUSTOMER_REF ?? 'acme-inc',
  name: process.env.DEMO_CUSTOMER_NAME ?? 'Acme Inc',
};

export const appUrl = process.env.APP_URL ?? 'http://localhost:3000';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Copy .env.example to .env.local and fill it in.`);
  return value;
}
