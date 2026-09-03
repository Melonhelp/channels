import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConnectButton } from '../src/ConnectButton';

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('<ConnectButton />', () => {
  it('renders a default label per channel', () => {
    render(<ConnectButton channel="instagram" createSetupLink={async () => 'https://x.test/s'} />);
    expect(screen.getByRole('button').textContent).toContain('Connect Instagram');
  });

  it('creates the setup link and navigates to it', async () => {
    const navigate = vi.fn();
    const createSetupLink = vi.fn(async () => 'https://channels.test/connect/instagram/setup_1');

    render(
      <ConnectButton channel="instagram" createSetupLink={createSetupLink} navigate={navigate} />,
    );
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(createSetupLink).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('https://channels.test/connect/instagram/setup_1');
  });

  it('accepts the full setup link object returned by the SDK', async () => {
    const navigate = vi.fn();

    render(
      <ConnectButton
        channel="whatsapp"
        createSetupLink={async () => ({
          id: 'setup_1',
          url: 'https://channels.test/connect/whatsapp/setup_1',
          status: 'active',
        })}
        navigate={navigate}
      />,
    );
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('https://channels.test/connect/whatsapp/setup_1'),
    );
  });

  it('calls onFailed and re-enables the button when createSetupLink throws', async () => {
    const navigate = vi.fn();
    const onFailed = vi.fn();
    const boom = new Error('500 internal_error');

    render(
      <ConnectButton
        channel="slack"
        createSetupLink={async () => {
          throw boom;
        }}
        onFailed={onFailed}
        navigate={navigate}
      />,
    );
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => expect(onFailed).toHaveBeenCalledTimes(1));
    expect(onFailed).toHaveBeenCalledWith(
      { status: 'failed', channel: 'slack', reason: 'setup_link_failed' },
      boom,
    );
    expect(navigate).not.toHaveBeenCalled();
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not start the flow when the click handler prevents it', async () => {
    const navigate = vi.fn();
    const createSetupLink = vi.fn(async () => 'https://channels.test/connect/slack/setup_1');

    render(
      <ConnectButton
        channel="slack"
        createSetupLink={createSetupLink}
        navigate={navigate}
        onClick={(event) => event.preventDefault()}
      />,
    );
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => expect(createSetupLink).not.toHaveBeenCalled());
    expect(navigate).not.toHaveBeenCalled();
  });

  it('fires onConnected when the page is loaded with a success return', () => {
    window.history.replaceState({}, '', '/?channels=connected&channel=slack&connectionId=conn_9');
    const onConnected = vi.fn();

    render(
      <ConnectButton
        channel="slack"
        createSetupLink={async () => 'https://x.test/s'}
        onConnected={onConnected}
      />,
    );

    expect(onConnected).toHaveBeenCalledWith({
      status: 'connected',
      channel: 'slack',
      connectionId: 'conn_9',
    });
  });
});
