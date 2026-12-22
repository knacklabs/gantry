import { Check, ExternalLink } from 'lucide-react';
import { useState, type MouseEvent, type ReactNode } from 'react';
import type { UseFormReturn } from 'react-hook-form';

import { Input } from '../../../ui/primitives/input';
import type { SlackPermissionGroup } from '../channel-account-queries';
import { SlackManifestDrawer, SlackTokenGuideDrawer } from './slack-drawers';
import { TOKEN_GUIDES, type SlackCredentials } from './slack-tokens';
import './slack-app-setup.css';

/** The two Slack token inputs with where to find them, inline errors and the token guide. */
export function SlackTokenFields({
  form,
  idPrefix,
}: {
  form: UseFormReturn<SlackCredentials>;
  idPrefix: string;
}) {
  const { errors } = form.formState;
  return (
    <>
      {TOKEN_GUIDES.map(({ key, title, path, prefix }) => {
        const error = errors[key]?.message;
        const id = idPrefix + '-' + key;
        return (
          <div className="workspace-token" key={key}>
            <label htmlFor={id}>{title}</label>
            <small id={id + '-path'}>{path}</small>
            <Input
              id={id}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={prefix + '…'}
              aria-invalid={Boolean(error)}
              aria-describedby={
                id + '-path' + (error ? ' ' + id + '-error' : '')
              }
              {...form.register(key)}
            />
            {error && (
              <small id={id + '-error'} role="alert">
                {error}
              </small>
            )}
          </div>
        );
      })}
      <SlackTokenGuideDrawer />
    </>
  );
}

/**
 * Slack's two setup steps: "Create the app" opens Slack with the employee's
 * manifest, and "Connect it" holds `children`. Without `createUrl`, the step
 * shows `missingLinkMessage`, or a disabled link while the link loads.
 */
export function SlackAppSetup({
  createUrl,
  missingLinkMessage,
  permissionGroups,
  employeeName,
  botName,
  connected,
  children,
}: {
  createUrl: string | null;
  missingLinkMessage?: ReactNode;
  permissionGroups: SlackPermissionGroup[];
  employeeName: string | undefined;
  /** Adds "Your Slack bot will be named …" to the first step. */
  botName?: string;
  connected: boolean;
  children: ReactNode;
}) {
  const [created, setCreated] = useState(connected);
  const [phase, setPhase] = useState(connected ? 2 : 1);

  function selectPhase(event: MouseEvent<HTMLElement>, next: number) {
    event.preventDefault();
    event.currentTarget.closest('details')!.dataset.pointer = String(
      event.detail > 0,
    );
    setPhase(next);
  }

  return (
    <>
      <details className="workspace-phase" open={phase === 1}>
        <summary onClick={(event) => selectPhase(event, 1)}>
          <span className="workspace-number" data-connected={created}>
            {created ? <Check aria-hidden /> : '1'}
          </span>
          <span>
            <strong>Create the app</strong>
            <span>One click — Slack opens ready to go</span>
          </span>
          <small>20 sec</small>
        </summary>
        <div className="workspace-phase-body">
          <p>
            Choose your workspace and press Create. In Slack, install it to the
            workspace, approve it, then generate an app-level token and copy the
            bot token.
            {botName ? (
              <>
                {' '}
                Your Slack bot will be named <strong>{botName}</strong>.
              </>
            ) : null}
          </p>
          {createUrl ? (
            <a
              className="workspace-primary"
              href={createUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => {
                setCreated(true);
                setPhase(2);
              }}
            >
              Create Gantry Slack App <ExternalLink aria-hidden />
            </a>
          ) : (
            (missingLinkMessage ?? (
              <a className="workspace-primary" role="link" aria-disabled="true">
                Create Gantry Slack App <ExternalLink aria-hidden />
              </a>
            ))
          )}
          <SlackManifestDrawer
            createUrl={createUrl}
            permissionGroups={permissionGroups}
            employeeName={employeeName}
          />
        </div>
      </details>
      <details className="workspace-phase" open={phase === 2}>
        <summary onClick={(event) => selectPhase(event, 2)}>
          <span className="workspace-number" data-connected={connected}>
            {connected ? <Check aria-hidden /> : '2'}
          </span>
          <span>
            <strong>Connect it</strong>
            <span>Paste two tokens and you are done</span>
          </span>
          <small>30 sec</small>
        </summary>
        <div className="workspace-phase-body">{children}</div>
      </details>
    </>
  );
}
