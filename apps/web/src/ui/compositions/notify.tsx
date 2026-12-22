import { LogIn, WifiOff } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { isReportedRequestError } from '../../lib/auth/request-errors';
import {
  expiredSessionPath,
  getSessionState,
  useSessionState,
} from '../../lib/auth/session-store';
import { toast } from '../primitives/toast';

const connectionId = 'connection';
const signedOutId = 'signed-out';
const signedInId = 'signed-in';
const errorMs = 8_000;
const signedOutMs = 10_000;

type NotifyOptions = {
  description?: string;
  action?: { label: string; onClick: () => void };
  id?: string;
};

/** An action that opens a page in a new tab, so the current page and its edits stay. */
export function linkAction(label: string, path: string) {
  return {
    label,
    onClick: () => window.open(path, '_blank', 'noopener'),
  };
}

export const notify = {
  success: (title: string, options?: NotifyOptions) =>
    toast.success(title, options),
  info: (title: string, options?: NotifyOptions) => toast.info(title, options),
  warning: (title: string, options?: NotifyOptions) =>
    toast.warning(title, options),
  error: (title: string, options?: NotifyOptions) =>
    toast.error(title, { duration: errorMs, ...options }),
  /** Raises an error toast unless a connection or sign-in toast already told the user. */
  failed: (error: unknown, title: string, description?: string) => {
    if (!isReportedRequestError(error)) notify.error(title, { description });
  },
};

const connectionToasts = {
  offline: {
    title: "You're offline",
    description: "Changes won't save until you reconnect.",
    duration: Number.POSITIVE_INFINITY,
  },
  'action-offline': {
    title: "You're offline",
    description: "Your change wasn't saved.",
    duration: Number.POSITIVE_INFINITY,
  },
  unreachable: {
    title: "Can't reach Gantry",
    description: "Your change wasn't saved. Try again.",
    duration: errorMs,
  },
} as const;

export function notifyConnection(kind: keyof typeof connectionToasts) {
  const { title, description, duration } = connectionToasts[kind];
  toast(title, {
    id: connectionId,
    description,
    duration,
    icon: (
      <WifiOff aria-hidden="true" className="size-4 text-status-attention" />
    ),
  });
}

export function notifySignedOut() {
  toast("You're signed out", {
    id: signedOutId,
    description: 'Sign in again to save your change.',
    duration: signedOutMs,
    icon: <LogIn aria-hidden="true" className="size-4 text-danger" />,
    action: linkAction('Sign in', expiredSessionPath(getSessionState().mode)),
  });
}

/** Called once by the Console shell. */
export function useConnectionToasts() {
  const { signedOut } = useSessionState();
  const wasSignedOut = useRef(false);

  useEffect(() => {
    const goOffline = () => notifyConnection('offline');
    const goOnline = () => {
      toast.dismiss(connectionId);
      notify.success('Back online');
    };
    if (!navigator.onLine) goOffline();
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  useEffect(() => {
    if (wasSignedOut.current && !signedOut) {
      toast.dismiss(signedOutId);
      notify.success('Signed in again', { id: signedInId });
    }
    wasSignedOut.current = signedOut;
  }, [signedOut]);
}
