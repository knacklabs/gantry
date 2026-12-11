import fs from 'fs';
import path from 'path';
import { getGantryHome } from './gantry-home.js';
import { IPC_INTERACTION_RETENTION_TTL_MS } from './ipc-interaction-lifetime.js';
type PermissionTimeoutContext = 'interactive' | 'autonomous';
export const NO_PERMISSION_TIMEOUT_MS = 0;
const INTERACTIVE_MIN_MS = 10_000;
const INTERACTIVE_DEFAULT_MS = NO_PERMISSION_TIMEOUT_MS;
const INTERACTIVE_KEYS = [
  'GANTRY_INTERACTIVE_PERMISSION_TIMEOUT_MS',
  'PERMISSION_APPROVAL_TIMEOUT_MS',
  'GANTRY_PERMISSION_TIMEOUT_MS',
] as const;
const RUNTIME_ENV_KEYS = new Set<string>(INTERACTIVE_KEYS);
let runtimeEnvCache: Record<string, string | undefined> | undefined;
export function getPermissionTimeoutMs(
  _context: PermissionTimeoutContext,
  env: Record<string, string | undefined> = process.env,
  fallbackEnv: Record<string, string | undefined> = {},
): number {
  const raw = firstValue(env, fallbackEnv, runtimeEnv());
  const parsed = parseInt(raw || String(INTERACTIVE_DEFAULT_MS), 10);
  const timeoutMs = Number.isFinite(parsed) ? parsed : INTERACTIVE_DEFAULT_MS;
  return timeoutMs === NO_PERMISSION_TIMEOUT_MS
    ? NO_PERMISSION_TIMEOUT_MS
    : Math.max(INTERACTIVE_MIN_MS, timeoutMs);
}
export function resolvePermissionApprovalTimeoutMs(
  env: Record<string, string | undefined> = process.env,
  fallbackEnv: Record<string, string | undefined> = {},
): number {
  return getPermissionTimeoutMs('interactive', env, fallbackEnv);
}

export const SCHEDULER_WAIT_RESPONSE_GRACE_MS = 10_000;

export function schedulerNotificationApprovalLifetimeMs(
  env: Record<string, string | undefined> = process.env,
): number {
  return Math.min(
    getPermissionTimeoutMs('interactive', env) ||
      IPC_INTERACTION_RETENTION_TTL_MS,
    IPC_INTERACTION_RETENTION_TTL_MS,
  );
}
function firstValue(
  ...sources: Array<Record<string, string | undefined>>
): string | undefined {
  for (const source of sources) {
    for (const key of INTERACTIVE_KEYS) {
      const value = source[key]?.trim();
      if (value) return value;
    }
  }
  return undefined;
}
function runtimeEnv(): Record<string, string | undefined> {
  if (runtimeEnvCache) return runtimeEnvCache;
  try {
    const entries = fs
      .readFileSync(path.join(getGantryHome(), '.env'), 'utf8')
      .split(/\r?\n/)
      .flatMap((line) => {
        const match = /^([^#=\s]+)\s*=\s*(.*)$/.exec(line.trim());
        return match && RUNTIME_ENV_KEYS.has(match[1])
          ? [[match[1], match[2].replace(/^(['"])(.*)\1$/, '$2')]]
          : [];
      });
    return (runtimeEnvCache = Object.fromEntries(entries));
  } catch {
    runtimeEnvCache = {};
  }
  return runtimeEnvCache;
}
export const PERMISSION_APPROVAL_TIMEOUT_MS =
  resolvePermissionApprovalTimeoutMs();
