import { useCallback, useEffect, useRef, useState } from 'react';

/** Status of the setup link itself, plus the progress of the flow behind it. */
export type SetupLinkStatusValue =
  | 'pending'
  | 'active'
  | 'completed'
  | 'failed'
  | 'expired'
  | 'revoked'
  | (string & {});

export interface SetupLinkStatusResponse {
  /** Link lifecycle: `active` | `expired` | `revoked` (older gateways return the flow status here). */
  status: SetupLinkStatusValue;
  /** Flow progress: `pending` | `completed` | `failed`. */
  setupStatus?: SetupLinkStatusValue;
  connectionId?: string | null;
  reason?: string | null;
}

const TERMINAL = new Set(['completed', 'failed', 'expired', 'revoked']);

/** Returns the terminal state of a status response, or `null` while it is still pending. */
export function terminalSetupStatus(
  response: SetupLinkStatusResponse | null,
): SetupLinkStatusValue | null {
  if (!response) return null;
  if (response.status === 'expired' || response.status === 'revoked') return response.status;
  const effective = response.setupStatus ?? response.status;
  return TERMINAL.has(effective as string) ? effective : null;
}

export interface UseSetupLinkStatusOptions {
  /** Poll interval in ms. Default 3000. */
  intervalMs?: number;
  /** Set to `false` to pause polling. Default `true`. */
  enabled?: boolean;
  onCompleted?: (response: SetupLinkStatusResponse) => void;
  onFailed?: (response: SetupLinkStatusResponse) => void;
  onError?: (error: Error) => void;
  /** Injectable fetch, for tests or for adding credentials/headers. */
  fetcher?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface UseSetupLinkStatusResult {
  status: SetupLinkStatusValue | null;
  setupStatus: SetupLinkStatusValue | null;
  connectionId: string | null;
  data: SetupLinkStatusResponse | null;
  error: Error | null;
  loading: boolean;
  /** `true` once the link reached a terminal state — polling has stopped. */
  done: boolean;
  /** Poll once, right now. */
  refresh: () => Promise<SetupLinkStatusResponse | null>;
}

/**
 * Polls `GET /connect/:channel/:token/status` until the setup link reaches a
 * terminal state. Public endpoint — no API key involved, safe from the browser.
 *
 * ```tsx
 * const { status, connectionId } = useSetupLinkStatus(statusUrl, { intervalMs: 2000 });
 * ```
 */
export function useSetupLinkStatus(
  statusUrl: string | null | undefined,
  options: UseSetupLinkStatusOptions = {},
): UseSetupLinkStatusResult {
  const { intervalMs = 3000, enabled = true, fetcher } = options;
  const [data, setData] = useState<SetupLinkStatusResponse | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const latest = useRef(options);
  latest.current = options;
  const mounted = useRef(true);
  const finished = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A new link resets the machine.
  useEffect(() => {
    finished.current = false;
    setDone(false);
    setData(null);
    setError(null);
  }, [statusUrl]);

  const refresh = useCallback(async (): Promise<SetupLinkStatusResponse | null> => {
    if (!statusUrl) return null;
    const doFetch = fetcher ?? globalThis.fetch;
    if (typeof doFetch !== 'function') {
      const err = new Error('No fetch implementation available');
      if (mounted.current) setError(err);
      return null;
    }
    if (mounted.current) setLoading(true);
    try {
      const response = await doFetch(statusUrl, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Setup link status failed: HTTP ${response.status}`);
      const body = (await response.json()) as SetupLinkStatusResponse;
      if (!mounted.current) return body;
      setData(body);
      setError(null);

      const terminal = terminalSetupStatus(body);
      if (terminal && !finished.current) {
        finished.current = true;
        setDone(true);
        if (terminal === 'completed') latest.current.onCompleted?.(body);
        else latest.current.onFailed?.(body);
      }
      return body;
    } catch (cause) {
      const err = cause instanceof Error ? cause : new Error(String(cause));
      if (mounted.current) setError(err);
      latest.current.onError?.(err);
      return null;
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [statusUrl, fetcher]);

  useEffect(() => {
    if (!statusUrl || !enabled || done) return;
    let cancelled = false;
    void refresh();
    const timer = setInterval(() => {
      if (cancelled || finished.current) return;
      void refresh();
    }, Math.max(500, intervalMs));
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [statusUrl, enabled, intervalMs, done, refresh]);

  return {
    status: data?.status ?? null,
    setupStatus: data?.setupStatus ?? null,
    connectionId: data?.connectionId ?? null,
    data,
    error,
    loading,
    done,
    refresh,
  };
}
