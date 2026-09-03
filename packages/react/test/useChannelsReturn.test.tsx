import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  failureMessage,
  parseChannelsReturn,
  stripChannelsParams,
  useChannelsReturn,
} from '../src/useChannelsReturn';
import type { ChannelsReturn } from '../src/types';

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

function Probe(props: {
  onConnected?: (r: ChannelsReturn) => void;
  onFailed?: (r: ChannelsReturn) => void;
  channel?: 'instagram' | 'whatsapp';
}) {
  const result = useChannelsReturn(props);
  return <div data-testid="result">{result ? `${result.status}:${result.channel ?? '-'}` : 'none'}</div>;
}

describe('parseChannelsReturn', () => {
  it('parses a successful return', () => {
    expect(
      parseChannelsReturn(
        '?channels=connected&channel=instagram&connectionId=conn_abc&setupLinkId=setup_xyz',
      ),
    ).toEqual({
      status: 'connected',
      channel: 'instagram',
      connectionId: 'conn_abc',
      setupLinkId: 'setup_xyz',
    });
  });

  it('parses a failure with a reason slug', () => {
    expect(parseChannelsReturn('channels=failed&channel=slack&reason=user_denied')).toEqual({
      status: 'failed',
      channel: 'slack',
      reason: 'user_denied',
    });
  });

  it('ignores unrelated or malformed query strings', () => {
    expect(parseChannelsReturn('')).toBeNull();
    expect(parseChannelsReturn('?foo=bar')).toBeNull();
    expect(parseChannelsReturn('?channels=whatever')).toBeNull();
  });
});

describe('stripChannelsParams', () => {
  it('removes only the Channels params', () => {
    expect(
      stripChannelsParams('https://app.test/settings?tab=inbox&channels=connected&channel=slack&connectionId=conn_1#anchor'),
    ).toBe('/settings?tab=inbox#anchor');
  });
});

describe('failureMessage', () => {
  it('maps known slugs and falls back for unknown ones', () => {
    expect(failureMessage('link_expired')).toMatch(/expired/i);
    expect(failureMessage('something_new')).toBe('The connection could not be completed.');
    expect(failureMessage(undefined)).toBe('The connection could not be completed.');
  });
});

describe('useChannelsReturn', () => {
  it('fires onConnected once and cleans the URL', () => {
    window.history.replaceState(
      {},
      '',
      '/dashboard?tab=channels&channels=connected&channel=instagram&connectionId=conn_abc',
    );
    const onConnected = vi.fn();

    render(<Probe onConnected={onConnected} />);

    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onConnected).toHaveBeenCalledWith({
      status: 'connected',
      channel: 'instagram',
      connectionId: 'conn_abc',
    });
    expect(screen.getByTestId('result').textContent).toBe('connected:instagram');
    expect(window.location.search).toBe('?tab=channels');
  });

  it('fires onFailed with the reason slug', () => {
    window.history.replaceState({}, '', '/?channels=failed&channel=whatsapp&reason=link_expired');
    const onConnected = vi.fn();
    const onFailed = vi.fn();

    render(<Probe onConnected={onConnected} onFailed={onFailed} />);

    expect(onConnected).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledWith({
      status: 'failed',
      channel: 'whatsapp',
      reason: 'link_expired',
    });
    expect(window.location.search).toBe('');
  });

  it('ignores a return for a different channel', () => {
    window.history.replaceState({}, '', '/?channels=connected&channel=slack&connectionId=conn_1');
    const onConnected = vi.fn();

    render(<Probe channel="instagram" onConnected={onConnected} />);

    expect(onConnected).not.toHaveBeenCalled();
    expect(screen.getByTestId('result').textContent).toBe('none');
    expect(window.location.search).toBe('?channels=connected&channel=slack&connectionId=conn_1');
  });

  it('does nothing when there is no Channels query', () => {
    window.history.replaceState({}, '', '/?tab=general');
    const onConnected = vi.fn();
    const onFailed = vi.fn();

    render(<Probe onConnected={onConnected} onFailed={onFailed} />);

    expect(onConnected).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?tab=general');
  });
});
