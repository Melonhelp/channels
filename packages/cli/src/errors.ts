/** A user-facing failure: printed without a stack trace. */
export class CliError extends Error {
  readonly hint?: string;
  readonly exitCode: number;

  constructor(message: string, options: { hint?: string; exitCode?: number } = {}) {
    super(message);
    this.name = 'CliError';
    this.hint = options.hint;
    this.exitCode = options.exitCode ?? 1;
  }
}

/** An error returned by the gateway: `{ error: "<slug>", detail? }`. */
export class ApiError extends CliError {
  readonly status: number;
  readonly slug: string;
  readonly detail: unknown;

  constructor(status: number, slug: string, detail: unknown, message?: string) {
    super(message ?? `${status} ${slug}`, { hint: hintForSlug(slug), exitCode: 1 });
    this.name = 'ApiError';
    this.status = status;
    this.slug = slug;
    this.detail = detail;
  }
}

/**
 * Maps API error slugs (see docs/CONTRACT.md) to something the developer can act on.
 * Keep the copy short: it is printed right under the error line.
 */
const HINTS: Record<string, string> = {
  unauthenticated: 'No API key was sent. Run `channels login`, or set CHANNELS_API_KEY.',
  invalid_api_key: 'That API key does not exist or was revoked. Run `channels login` again.',
  forbidden: 'This API key cannot see that resource. Check you are on the right project.',
  missing_api_key: 'Run `channels login`, or set CHANNELS_API_KEY in your environment.',
  connection_not_found:
    'No connection with that id is routed to your project. Run `channels connections list`.',
  contact_not_found:
    'That peer has never messaged this connection, so there is no 24h window yet.',
  connection_not_active:
    'The connection is EXPIRED or DISCONNECTED. Create a reconnect setup link: `channels setup-links create --channel <channel> --customer <ref> --reconnect <conn_id>`.',
  connection_already_linked:
    'That account already belongs to another customer. Disconnect it first, or use a different customer ref.',
  window_expired:
    'The 24h window is closed. For WhatsApp send a template; for Instagram wait for the customer to write, or pass --human-agent if a human is replying (extends to 7 days).',
  instagram_token_invalid:
    'Meta revoked the token; the connection is now EXPIRED. Send the customer a reconnect setup link.',
  invalid_input: 'The request body failed validation — `detail` carries the field-level issues.',
  link_expired: 'That setup link expired. Create a new one with `channels setup-links create`.',
  already_used: 'That setup link was already completed. Create a new one.',
  reconnect_mismatch:
    'The account authorised does not match --reconnect. Ask the customer to log into the original account.',
  not_professional_account:
    'The Instagram account must be Business or Creator, and linked from the Instagram app.',
  webhook_paused:
    'Deliveries are paused after repeated failures. Fix your endpoint, then run `channels webhook resume`.',
  webhook_url_missing:
    'This project has no webhook URL yet. Set one in the console, then run `channels webhook test`.',
  rate_limited: 'You are being rate limited. Back off and retry; see the Retry-After header.',
  not_found: 'That resource does not exist on this project.',
};

export function hintForSlug(slug: string): string | undefined {
  return HINTS[slug];
}

export function knownSlugs(): string[] {
  return Object.keys(HINTS);
}
