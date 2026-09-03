import { ApiClient, type Api } from './api.js';
import { DEFAULT_BASE_URL, DEFAULT_PROFILE, getProfile, type Profile } from './config.js';
import { createOutput, type Output } from './output.js';

export interface GlobalOptions {
  profile?: string;
  json?: boolean;
  baseUrl?: string;
  apiKey?: string;
}

export interface Context {
  api: Api;
  out: Output;
  json: boolean;
  profileName: string;
  profile: Profile;
  baseUrl: string;
  apiKey?: string;
}

export interface ContextDeps {
  createApi?: (options: { baseUrl: string; apiKey?: string }) => Api;
  createOut?: (options: { json: boolean }) => Output;
  loadProfile?: (name: string) => Profile;
}

export function resolveBaseUrl(options: GlobalOptions, profile: Profile): string {
  return (
    options.baseUrl ??
    process.env.CHANNELS_API_URL ??
    profile.baseUrl ??
    DEFAULT_BASE_URL
  ).replace(/\/+$/, '');
}

export function resolveApiKey(options: GlobalOptions, profile: Profile): string | undefined {
  return options.apiKey ?? process.env.CHANNELS_API_KEY ?? profile.apiKey;
}

export function createContext(options: GlobalOptions, deps: ContextDeps = {}): Context {
  const profileName = options.profile ?? process.env.CHANNELS_PROFILE ?? DEFAULT_PROFILE;
  const loadProfile = deps.loadProfile ?? getProfile;
  const profile = loadProfile(profileName);
  const baseUrl = resolveBaseUrl(options, profile);
  const apiKey = resolveApiKey(options, profile);
  const json = Boolean(options.json);
  const createApi = deps.createApi ?? ((opts) => new ApiClient(opts));
  const createOut = deps.createOut ?? ((opts) => createOutput(opts));
  return {
    api: createApi({ baseUrl, apiKey }),
    out: createOut({ json }),
    json,
    profileName,
    profile,
    baseUrl,
    apiKey,
  };
}
