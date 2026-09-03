import type { Connection } from '@melonhelp/channels-react';

import { channels, customer } from '../lib/channels';

import { ConnectPanel } from './connect-panel';

// The connection list is read on every request so a fresh connection shows up
// right after `router.refresh()`.
export const dynamic = 'force-dynamic';

export default async function Home() {
  const page = await channels.connections.list({ customer: customer.ref, limit: 20 });

  return (
    <main style={{ maxWidth: 720, margin: '0 auto', padding: '48px 20px', display: 'grid', gap: 32 }}>
      <header>
        <h1 style={{ fontSize: 24, margin: '0 0 6px' }}>Melonhelp Channels — Next.js example</h1>
        <p style={{ color: '#6b7280', margin: 0, fontSize: 14 }}>
          Customer <strong>{customer.name}</strong> (<code>{customer.ref}</code>). Inbound messages
          hit <code>/api/webhooks/channels</code> and get an automatic reply.
        </p>
      </header>

      <ConnectPanel connections={page.data as Connection[]} />
    </main>
  );
}
