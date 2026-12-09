import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadEnv, resetEnvCache } from '../../config/env';

const PROJECT_ID = 'sub_secret_project_id';

vi.mock('../../shared/prisma', () => ({
  prisma: {
    subscriber: {
      findFirst: vi.fn(async () => ({ id: 'sub_secret_project_id' })),
      count: vi.fn(async () => 2),
    },
    tenant: { count: vi.fn(async () => 5) },
    connection: {
      groupBy: vi.fn(async () => [
        { channel: 'WHATSAPP', _count: { _all: 3 } },
        { channel: 'SLACK', _count: { _all: 1 } },
      ]),
    },
    inboundMessage: { count: vi.fn(async () => 40) },
    outboundMessage: { count: vi.fn(async () => 12) },
  },
}));

const { prisma } = await import('../../shared/prisma');
const { buildReport, instanceIdFrom, sendReport, subscribeToSecurityUpdates } = await import('./telemetry');

const saved = { ...process.env };

function setEnv(vars: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
}

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));

beforeEach(() => {
  setEnv({ NODE_ENV: 'development', FAKE_PROVIDERS: undefined, CHANNELS_TELEMETRY: undefined, DO_NOT_TRACK: undefined, TELEMETRY_URL: undefined });
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  process.env = { ...saved };
  resetEnvCache();
  vi.unstubAllGlobals();
});

describe('telemetry switch', () => {
  it('is on by default outside tests', () => {
    expect(loadEnv().telemetry).toBe(true);
  });

  it.each(['0', 'false', 'off', 'no', ' OFF '])('turns off with CHANNELS_TELEMETRY=%s', (v) => {
    setEnv({ CHANNELS_TELEMETRY: v });
    expect(loadEnv().telemetry).toBe(false);
  });

  it('turns off with DO_NOT_TRACK=1', () => {
    setEnv({ DO_NOT_TRACK: '1' });
    expect(loadEnv().telemetry).toBe(false);
  });

  it('is always off in tests', () => {
    setEnv({ NODE_ENV: 'test' });
    expect(loadEnv().telemetry).toBe(false);
  });
});

describe('instanceIdFrom', () => {
  it('is a stable 32-char hash that does not reveal the project id', () => {
    const id = instanceIdFrom(PROJECT_ID);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(id).toBe(instanceIdFrom(PROJECT_ID));
    expect(id).not.toContain('secret');
    expect(instanceIdFrom('another')).not.toBe(id);
  });
});

describe('buildReport', () => {
  it('has only versions, settings and counts', async () => {
    const report = await buildReport();
    expect(report).toMatchObject({
      schema: 1,
      instance_id: instanceIdFrom(PROJECT_ID),
      usage: {
        projects: 2,
        tenants: 5,
        active_connections: { whatsapp: 3, instagram: 0, slack: 1, email: 0 },
        inbound_messages_24h: 40,
        outbound_messages_24h: 12,
      },
    });
    expect(JSON.stringify(report)).not.toContain(PROJECT_ID);
    expect(JSON.stringify(report)).not.toContain(process.env.DATABASE_URL ?? '\u0000');
  });

  it('is null before the first project exists', async () => {
    vi.mocked(prisma.subscriber.findFirst).mockResolvedValueOnce(null);
    expect(await buildReport()).toBeNull();
  });
});

describe('sendReport', () => {
  it('posts the report to TELEMETRY_URL/v1/ping', async () => {
    setEnv({ TELEMETRY_URL: 'https://telemetry.test/' });
    expect(await sendReport()).toBe('sent');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://telemetry.test/v1/ping');
    expect(JSON.parse(String(init?.body)).instance_id).toBe(instanceIdFrom(PROJECT_ID));
  });

  it('sends nothing when turned off', async () => {
    setEnv({ CHANNELS_TELEMETRY: '0' });
    expect(await sendReport()).toBe('disabled');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws when the server is unreachable', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ENOTFOUND'));
    expect(await sendReport()).toBe('failed');
  });
});

describe('subscribeToSecurityUpdates', () => {
  it('sends the email with the instance id when telemetry is on', async () => {
    expect(await subscribeToSecurityUpdates('ops@example.com')).toBe(true);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({ email: 'ops@example.com', instance_id: instanceIdFrom(PROJECT_ID) });
  });

  it('leaves the instance id out when telemetry is off', async () => {
    setEnv({ CHANNELS_TELEMETRY: '0' });
    await subscribeToSecurityUpdates('ops@example.com');
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body.email).toBe('ops@example.com');
    expect(body).not.toHaveProperty('instance_id');
  });
});
