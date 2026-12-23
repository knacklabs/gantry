import { ExternalLink, Info, RefreshCw } from 'lucide-react';
import { Button, buttonVariants } from '../primitives/button';
import type { NamesStatus } from './person-label';
import './person-picker.css';

export function PeopleNamesHint({
  namesStatus,
  checkAgain,
  checking,
}: {
  namesStatus: NamesStatus;
  checkAgain: () => void;
  checking: boolean;
}) {
  if (namesStatus === 'shown') return null;
  const retry = (
    <Button type="button" disabled={checking} onClick={checkAgain}>
      <RefreshCw aria-hidden="true" />
      {checking ? 'Checking…' : 'Check again'}
    </Button>
  );
  if (namesStatus === 'unavailable')
    return (
      <div className="people-note" role="note">
        Slack did not send names just now. {retry}
      </div>
    );
  return (
    <div className="people-hint" role="note">
      <p>
        <Info size={14} aria-hidden="true" />
        Slack is not sharing names with Gantry yet
      </p>
      <p>
        So people show as Slack member codes. To see their names and photos:
      </p>
      <ol>
        <li>
          Open your Slack app&apos;s settings and go to OAuth &amp; Permissions.
        </li>
        <li>
          Under Bot Token Scopes, add <strong>users:read</strong> (the Users
          permission).
        </li>
        <li>
          Click Reinstall to Workspace, then come back and press Check again.
        </li>
      </ol>
      <div className="people-hint-actions">
        <a
          className={buttonVariants({ variant: 'outline' })}
          target="_blank"
          rel="noreferrer"
          href="https://api.slack.com/apps"
        >
          Open Slack app settings <ExternalLink aria-hidden="true" />
        </a>
        {retry}
      </div>
    </div>
  );
}
