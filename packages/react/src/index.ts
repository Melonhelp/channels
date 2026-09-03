export { ChannelIcon, type ChannelIconProps } from './ChannelIcon';
export {
  ConnectButton,
  type ConnectButtonProps,
  type SetupLinkResult,
} from './ConnectButton';
export { ConnectionCard, type ConnectionCardProps } from './ConnectionCard';
export {
  WindowBadge,
  formatCountdown,
  windowDeadline,
  type WindowBadgeProps,
} from './WindowBadge';

export {
  CHANNELS_RETURN_PARAMS,
  FAILURE_MESSAGES,
  failureMessage,
  parseChannelsReturn,
  stripChannelsParams,
  useChannelsReturn,
  type UseChannelsReturnOptions,
} from './useChannelsReturn';
export {
  terminalSetupStatus,
  useSetupLinkStatus,
  type SetupLinkStatusResponse,
  type SetupLinkStatusValue,
  type UseSetupLinkStatusOptions,
  type UseSetupLinkStatusResult,
} from './useSetupLinkStatus';

export {
  CHANNEL_ACCENTS,
  CHANNEL_LABELS,
  DEFAULT_THEME,
  resolveTheme,
  type ResolvedTheme,
} from './theme';

export {
  CHANNELS,
  type Channel,
  type ChannelsReturn,
  type ChannelsTheme,
  type Connection,
  type ConnectionStatus,
  type MessagingWindow,
  type SetupFailureReason,
  type WindowState,
} from './types';
