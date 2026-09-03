import type { SVGProps } from 'react';

import { CHANNEL_ACCENTS, CHANNEL_LABELS } from './theme';
import type { Channel } from './types';

export interface ChannelIconProps extends Omit<SVGProps<SVGSVGElement>, 'color'> {
  channel: Channel;
  /** Width and height in px. Default 20. */
  size?: number;
  /** Any CSS color, or `"currentColor"`. Defaults to the channel accent. */
  color?: string;
  /** Accessible title. Pass `null` to render a purely decorative icon. */
  title?: string | null;
}

/**
 * Simplified, self-contained channel glyphs: no icon font, no network request.
 * These are generic marks drawn for this package, not the platforms' logos.
 */
export function ChannelIcon({
  channel,
  size = 20,
  color,
  title,
  className,
  ...rest
}: ChannelIconProps) {
  const fill = color ?? CHANNEL_ACCENTS[channel];
  const label = title === undefined ? CHANNEL_LABELS[channel] : title;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role={label ? 'img' : 'presentation'}
      aria-hidden={label ? undefined : true}
      aria-label={label ?? undefined}
      className={className ?? 'melon-channels-icon'}
      data-channel={channel}
      {...rest}
    >
      {label ? <title>{label}</title> : null}
      {channel === 'whatsapp' ? (
        <>
          <path
            d="M12 2.2a9.8 9.8 0 0 0-8.4 14.8L2.2 21.8l4.9-1.3A9.8 9.8 0 1 0 12 2.2Z"
            fill={fill}
          />
          <path
            d="M8.7 7.3h.9c.25 0 .43.13.53.38l.83 2c.08.2.05.38-.08.53l-.6.68c-.15.17-.18.36-.07.55a7.2 7.2 0 0 0 3.03 2.93c.22.11.42.07.58-.12l.63-.73c.15-.17.33-.2.53-.11l1.9.93c.25.12.36.3.35.55l-.03.6c-.02.44-.25.79-.68 1.03-.5.28-1.04.4-1.62.36-2.8-.2-7.16-4.32-7.5-7.35-.07-.6.05-1.16.35-1.67.24-.4.6-.6 1.05-.6Z"
            fill="#ffffff"
          />
        </>
      ) : null}
      {channel === 'instagram' ? (
        <>
          <rect x="3" y="3" width="18" height="18" rx="5.2" stroke={fill} strokeWidth="1.9" />
          <circle cx="12" cy="12" r="4.1" stroke={fill} strokeWidth="1.9" />
          <circle cx="17.1" cy="6.9" r="1.25" fill={fill} />
        </>
      ) : null}
      {channel === 'slack' ? (
        <>
          <rect x="10.2" y="2" width="3.6" height="9" rx="1.8" fill={fill} />
          <rect x="10.2" y="13" width="3.6" height="9" rx="1.8" fill={fill} opacity="0.75" />
          <rect x="2" y="10.2" width="9" height="3.6" rx="1.8" fill={fill} opacity="0.55" />
          <rect x="13" y="10.2" width="9" height="3.6" rx="1.8" fill={fill} opacity="0.9" />
        </>
      ) : null}
      {channel === 'email' ? (
        <>
          <rect x="2.6" y="5" width="18.8" height="14" rx="2.6" stroke={fill} strokeWidth="1.9" />
          <path
            d="m3.8 7.4 7.3 5.1c.54.38 1.26.38 1.8 0l7.3-5.1"
            stroke={fill}
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </>
      ) : null}
    </svg>
  );
}
