import { useEffect, useSyncExternalStore } from 'react';

import type { BrowserAuthenticationMode } from './browser-auth';

export type SessionState = {
  readonly mode: BrowserAuthenticationMode | undefined;
  readonly absoluteExpiresAt: string | undefined;
  readonly signedOut: boolean;
  readonly endsSoon: boolean;
};

const endsSoonMs = 5 * 60_000;
const recheckMs = 60_000;
// setTimeout treats longer delays as zero, so wait in steps.
const longestTimerMs = 2 ** 31 - 1;

let state: SessionState = {
  mode: undefined,
  absoluteExpiresAt: undefined,
  signedOut: false,
  endsSoon: false,
};
const listeners = new Set<() => void>();
let handlingMounts = 0;

function update(patch: Partial<SessionState>) {
  const next = { ...state, ...patch };
  if (
    next.mode === state.mode &&
    next.absoluteExpiresAt === state.absoluteExpiresAt &&
    next.signedOut === state.signedOut &&
    next.endsSoon === state.endsSoon
  )
    return;
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSessionState() {
  return state;
}

export function useSessionState() {
  return useSyncExternalStore(subscribe, getSessionState);
}

export function rememberSession(session: {
  mode: BrowserAuthenticationMode;
  absoluteExpiresAt: string;
}) {
  const end = Date.parse(session.absoluteExpiresAt);
  update({
    mode: session.mode,
    absoluteExpiresAt: session.absoluteExpiresAt,
    signedOut: false,
    endsSoon: end - Date.now() <= endsSoonMs,
  });
}

export function markSignedOut() {
  update({ signedOut: true });
}

export function expiredSessionPath(
  mode: BrowserAuthenticationMode | undefined,
) {
  return mode === 'local'
    ? '/ui/auth/local?reason=session-expired'
    : '/ui/auth/sign-in';
}

export function sessionRenewalPath(
  mode: BrowserAuthenticationMode | undefined,
) {
  return mode === 'local'
    ? '/ui/auth/local/reauthorize'
    : '/ui/auth/reauthenticate';
}

/** True while the Console shell is mounted and can show a lost session itself. */
export function isHandlingSession() {
  return handlingMounts > 0;
}

function runAt(time: number, run: () => void) {
  let timer: number | undefined;
  const arm = () => {
    const wait = time - Date.now();
    if (wait <= 0) {
      run();
      return;
    }
    timer = window.setTimeout(arm, Math.min(wait, longestTimerMs));
  };
  arm();
  return () => window.clearTimeout(timer);
}

async function readSession() {
  const response = await fetch('/ui/api/auth/session', {
    credentials: 'same-origin',
  });
  if (response.status === 401) {
    markSignedOut();
    return;
  }
  if (!response.ok) return;
  const body: unknown = await response.json().catch(() => null);
  if (typeof body !== 'object' || body === null) return;
  const mode =
    'mode' in body && (body.mode === 'local' || body.mode === 'hosted')
      ? body.mode
      : state.mode;
  if (
    mode &&
    'absoluteExpiresAt' in body &&
    typeof body.absoluteExpiresAt === 'string'
  ) {
    rememberSession({ mode, absoluteExpiresAt: body.absoluteExpiresAt });
  }
}

/**
 * Mounted once by the Console shell. While it is mounted, a lost session
 * shows in the sidebar and in toasts and the page stays open.
 */
export function useConsoleSessionHandling() {
  const expiresAt = useSyncExternalStore(
    subscribe,
    () => state.absoluteExpiresAt,
  );

  useEffect(() => {
    handlingMounts += 1;
    return () => {
      handlingMounts -= 1;
    };
  }, []);

  useEffect(() => {
    const end = expiresAt ? Date.parse(expiresAt) : Number.NaN;
    if (Number.isNaN(end)) return;
    const stops = [
      runAt(end - endsSoonMs, () => update({ endsSoon: true })),
      runAt(end, markSignedOut),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [expiresAt]);

  // A session can also end from inactivity, which no timer can predict.
  useEffect(() => {
    let lastCheck = Date.now();
    let checking = false;
    async function check() {
      if (checking) return;
      const watching = state.signedOut || state.endsSoon;
      if (!watching && Date.now() - lastCheck < recheckMs) return;
      checking = true;
      lastCheck = Date.now();
      try {
        await readSession();
      } catch (error) {
        // Offline: keep what we know until the next check.
        if (!(error instanceof TypeError)) throw error;
      } finally {
        checking = false;
      }
    }
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') void check();
    }
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
}
