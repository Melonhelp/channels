import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_BASE_URL = 'http://localhost:4200';
export const DEFAULT_PROFILE = 'default';
export const DOCS_URL = 'https://github.com/melonhelp/channels/tree/main/docs';

export interface Profile {
  /** Project API key: `chk_<prefix>_<secret>`. */
  apiKey?: string;
  /** Gateway base URL. Defaults to a local gateway (`http://localhost:4200`). */
  baseUrl?: string;
  /**
   * Local signing secret used by `channels listen` to re-sign events before
   * forwarding them to your machine. Stable per profile so it can live in .env.
   */
  listenSecret?: string;
}

export interface ConfigFile {
  version: number;
  profiles: Record<string, Profile>;
}

const EMPTY_CONFIG: ConfigFile = { version: 1, profiles: {} };

/** `~/.config/melonhelp-channels` (honours `XDG_CONFIG_HOME` and `CHANNELS_CONFIG_DIR`). */
export function configDir(): string {
  const override = process.env.CHANNELS_CONFIG_DIR;
  if (override && override.trim()) return override;
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() ? xdg : path.join(os.homedir(), '.config');
  return path.join(base, 'melonhelp-channels');
}

export function configPath(): string {
  return path.join(configDir(), 'config.json');
}

export function readConfig(): ConfigFile {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<ConfigFile>;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      profiles: parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {},
    };
  } catch {
    return { ...EMPTY_CONFIG, profiles: {} };
  }
}

export function writeConfig(config: ConfigFile): void {
  const dir = configDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

export function getProfile(name = DEFAULT_PROFILE): Profile {
  return readConfig().profiles[name] ?? {};
}

export function setProfile(name: string, patch: Profile): Profile {
  const config = readConfig();
  const next: Profile = { ...(config.profiles[name] ?? {}), ...patch };
  config.profiles[name] = next;
  writeConfig(config);
  return next;
}

export function listProfiles(): string[] {
  return Object.keys(readConfig().profiles);
}
