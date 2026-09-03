'use client';

import {
  ConnectButton,
  ConnectionCard,
  failureMessage,
  type Channel,
  type Connection,
} from '@melonhelp/channels-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { createSetupLink, disconnectConnection } from './actions';

const CHANNELS: Channel[] = ['whatsapp', 'instagram', 'slack'];

export function ConnectPanel({ connections }: { connections: Connection[] }) {
  const router = useRouter();
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [, startTransition] = useTransition();

  return (
    <section style={{ display: 'grid', gap: 24 }}>
      <div>
        <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>Connect an account</h2>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          {CHANNELS.map((channel) => (
            <ConnectButton
              key={channel}
              channel={channel}
              // Server action — the API key stays on the server.
              createSetupLink={() => createSetupLink(channel)}
              onConnected={({ connectionId }) => {
                setNotice({ kind: 'ok', text: `Connected ${channel} (${connectionId}).` });
                // The webhook (setup.completed / connection.updated) is the source of
                // truth; this just refreshes the list we render above.
                startTransition(() => router.refresh());
              }}
              onFailed={({ reason }) => setNotice({ kind: 'error', text: failureMessage(reason) })}
            />
          ))}
        </div>
        <p style={{ color: '#6b7280', fontSize: 13, marginTop: 12 }}>
          Email addresses are provisioned server-side instead of through a consent screen —
          see <code>POST /v1/email/addresses</code>.
        </p>
      </div>

      {notice ? (
        <p
          role={notice.kind === 'error' ? 'alert' : 'status'}
          style={{
            margin: 0,
            padding: '10px 14px',
            borderRadius: 8,
            fontSize: 14,
            color: notice.kind === 'error' ? '#991b1b' : '#065f46',
            background: notice.kind === 'error' ? '#fee2e2' : '#d1fae5',
          }}
        >
          {notice.text}
        </p>
      ) : null}

      <div>
        <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>Connections</h2>
        {connections.length === 0 ? (
          <p style={{ color: '#6b7280', fontSize: 14 }}>Nothing connected yet.</p>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {connections.map((connection) => (
              <ConnectionCard
                key={connection.id}
                connection={connection}
                onDisconnect={async (c) => {
                  await disconnectConnection(c.id);
                  setNotice({ kind: 'ok', text: `Disconnected ${c.id}.` });
                }}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
