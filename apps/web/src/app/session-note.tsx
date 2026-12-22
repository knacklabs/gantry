import { LogIn } from 'lucide-react';

import {
  expiredSessionPath,
  sessionRenewalPath,
  useSessionState,
} from '../lib/auth/session-store';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../ui/primitives/tooltip';

/**
 * Shows in the sidebar when the session has ended or ends soon. It only reads
 * the session store, which the Console shell keeps current. Sign in again
 * opens in a new tab, so the page and its unsaved edits stay.
 */
export function SessionNote({ collapsed }: { collapsed: boolean }) {
  const { mode, signedOut, endsSoon } = useSessionState();
  if (!signedOut && !endsSoon) return null;

  const title = signedOut ? "You're signed out" : 'Session ends soon';
  // The renewal page needs a live session, so an ended session signs in instead.
  const href = signedOut ? expiredSessionPath(mode) : sessionRenewalPath(mode);
  const state = signedOut ? 'signed-out' : 'ends-soon';
  const link = {
    href,
    rel: 'noopener',
    target: '_blank',
  };

  if (collapsed) {
    const label = `${title}. Sign in again`;
    return (
      <div className="console-session-note" data-state={state} role="status">
        <Tooltip>
          <TooltipTrigger asChild>
            <a {...link} aria-label={label} className="console-session-icon">
              <LogIn size={17} aria-hidden="true" />
            </a>
          </TooltipTrigger>
          <TooltipContent side="right">{label}</TooltipContent>
        </Tooltip>
      </div>
    );
  }

  return (
    <div className="console-session-note" data-state={state} role="status">
      <p className="console-session-title">
        <LogIn size={15} aria-hidden="true" />
        {title}
      </p>
      {signedOut ? (
        <p className="console-session-text">
          Sign in to keep working. This page stays open.
        </p>
      ) : null}
      <a {...link} className="console-session-link">
        Sign in again
      </a>
    </div>
  );
}
