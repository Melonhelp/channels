import type { Api, RequestPlan } from './api.js';

export type ParamType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface ParamDef {
  name: string;
  type: ParamType;
  description: string;
  required?: boolean;
  enum?: readonly string[];
  default?: unknown;
}

export interface ActionExample {
  description: string;
  params: Record<string, unknown>;
}

export type Params = Record<string, unknown>;

export interface ActionDeps {
  api: Api;
}

export interface ActionDef {
  name: string;
  summary: string;
  /** true = does not change anything on the account. Surfaced as `annotations.readOnlyHint`. */
  readOnly: boolean;
  params: ParamDef[];
  examples?: ActionExample[];
  /** Most actions are a single API call described as data. */
  plan?: (params: Params) => RequestPlan;
  /** Actions that do not hit the API (docs search) or need extra work. */
  handler?: (params: Params, deps: ActionDeps) => Promise<unknown> | unknown;
  /** Extra guidance appended to the result, e.g. "the outcome arrives as message.status". */
  note?: string;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  /** Used when the caller omits `action`. Falls back to `help`. */
  defaultAction?: string;
  actions: ActionDef[];
}

export interface ToolResult {
  text: string;
  isError?: boolean;
}
