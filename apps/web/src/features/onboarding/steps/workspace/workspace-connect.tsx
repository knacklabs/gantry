import { Check, ExternalLink } from 'lucide-react';
import { useState, type MouseEvent } from 'react';

import { Button } from '../../../../ui/primitives/button';
import { Input } from '../../../../ui/primitives/input';
import type { OnboardingStatusResponse } from '../../api-types';
import { SlackManifestDrawer, SlackTokenGuideDrawer } from './slack-drawers';
import { TOKEN_GUIDES } from './slack-tokens';
import type { useWorkspace } from './use-workspace';

type WorkspaceState = ReturnType<typeof useWorkspace>;

function TokenForm({ state }: { state: WorkspaceState }) {
  const { form, pending, connect, edit } = state;
  const { errors } = form.formState;
  return (
    <form noValidate onSubmit={connect} onChange={edit}>
      <fieldset disabled={Boolean(pending)}>
        {TOKEN_GUIDES.map(({ key, title, path, prefix }) => {
          const error = errors[key]?.message;
          const id = 'workspace-' + key;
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
        <Button type="submit" className="workspace-primary">
          {pending === 'connect' ? 'Validating Slack…' : 'Connect'}
          <Check aria-hidden />
        </Button>
      </fieldset>
    </form>
  );
}

export function WorkspaceConnect({
  state,
  connected,
  status,
}: {
  state: WorkspaceState;
  connected: boolean;
  status: OnboardingStatusResponse;
}) {
  const manifestUrl = status.slackCreateManifestUrl;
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
          </p>
          {manifestUrl ? (
            <a
              className="workspace-primary"
              href={manifestUrl}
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
            <p role="alert">
              Reload saved progress to get your employee’s Slack app link.
            </p>
          )}
          <SlackManifestDrawer status={status} />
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
        <div className="workspace-phase-body">
          {connected && !state.editing ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="workspace-connected">
                <Check aria-hidden />
                Slack connected
              </span>
              <Button
                type="button"
                variant="link"
                className="p-0 text-[12px] text-text-secondary underline"
                disabled={Boolean(state.pending)}
                onClick={state.reconnect}
              >
                Use different tokens
              </Button>
            </div>
          ) : (
            <TokenForm state={state} />
          )}
        </div>
      </details>
    </>
  );
}
