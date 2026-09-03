'use server';

import type { ChannelSlug } from '@melonhelp/channels-sdk';
import { revalidatePath } from 'next/cache';

import { appUrl, channels, customer } from '../lib/channels';

const ALLOWED: ChannelSlug[] = ['whatsapp', 'instagram', 'slack', 'email'];

/**
 * Creates a hosted setup link and returns its URL.
 *
 * This runs on the server, so the API key never reaches the browser —
 * `<ConnectButton createSetupLink={…}>` only receives the resulting URL.
 */
export async function createSetupLink(channel: ChannelSlug): Promise<string> {
  // The channel arrives from the client: validate it.
  if (!ALLOWED.includes(channel)) throw new Error(`Unsupported channel: ${channel}`);

  const link = await channels.setupLinks.create({
    channel,
    customer: { ref: customer.ref, name: customer.name },
    // Channels appends ?channels=connected&channel=…&connectionId=…&setupLinkId=…
    returnUrl: appUrl,
    // …and ?channels=failed&reason=<slug> here.
    failureUrl: appUrl,
    language: 'en',
    theme: { primaryColor: '#111827' },
  });

  return link.url;
}

/** Disconnects an account. The connection stays in the API with status DISCONNECTED. */
export async function disconnectConnection(connectionId: string): Promise<void> {
  await channels.connections.disconnect(connectionId);
  revalidatePath('/');
}

/** Re-runs the OAuth flow for one existing connection (Instagram tokens last 60 days). */
export async function createReconnectLink(
  channel: ChannelSlug,
  connectionId: string,
): Promise<string> {
  const link = await channels.setupLinks.create({
    channel,
    customer: { ref: customer.ref, name: customer.name },
    returnUrl: appUrl,
    failureUrl: appUrl,
    reconnectConnectionId: connectionId,
  });
  return link.url;
}
