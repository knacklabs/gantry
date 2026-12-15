import type { MouseEvent } from 'react';
import { Check, ChevronDown, ExternalLink } from 'lucide-react';

import { TextField } from '../../../../ui/compositions/text-field';
import { Button } from '../../../../ui/primitives/button';
import type { OnboardingStatusResponse } from '../../api-types';
import { SlackManifestDrawer, SlackTokenGuideDrawer } from './slack-drawers';
import type { useWorkspace } from './use-workspace';

function markPointerOpen(event: MouseEvent<HTMLElement>) {
  event.currentTarget
    .closest('details')
    ?.setAttribute('data-pointer', String(event.detail > 0));
}

type WorkspaceState = ReturnType<typeof useWorkspace>;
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
  const { form, pending, connect, edit } = state;
  const { errors } = form.formState;
  return (
    <>
      <details className="workspace-phase">
        <summary onClick={markPointerOpen}>
          <span className="workspace-number">1</span>
          <span>
            <strong>Create a Slack app</strong>
            <span>Open Slack with the app settings ready.</span>
          </span>
          <ChevronDown aria-hidden="true" />
        </summary>
        <div className="workspace-phase-body">
          <p>
            Choose your workspace in Slack, create the app, then select Install
            to Workspace and Allow. If approval is required, ask your Slack
            administrator to approve it.
          </p>
          {manifestUrl ? (
            <a
              className="workspace-create"
              href={manifestUrl}
              target="_blank"
              rel="noreferrer"
            >
              Create Slack app <ExternalLink aria-hidden="true" />
            </a>
          ) : (
            <p role="alert">
              Reload saved progress to get your employee’s Slack app link.
            </p>
          )}
          <SlackManifestDrawer status={status} />
          <p>
            The app uses Socket Mode to receive messages. You choose its
            conversation and approver in the next step.
          </p>
        </div>
      </details>
      <details className="workspace-phase" open>
        <summary onClick={markPointerOpen}>
          <span className="workspace-number" data-connected={connected}>
            {connected ? <Check aria-hidden="true" /> : '2'}
          </span>
          <span>
            <strong>Connect Slack</strong>
            <span>
              {connected
                ? 'Workspace saved. Enter new tokens to reconnect.'
                : 'Bring back two tokens from the same Slack app.'}
            </span>
          </span>
          <ChevronDown aria-hidden="true" />
        </summary>
        <form
          className="workspace-phase-body"
          noValidate
          onSubmit={(event) => void connect(event)}
          onChange={edit}
        >
          <div className="workspace-token-guides">
            <p>
              <strong>App token</strong>Basic Information → App-Level Tokens.
              Generate an <code>xapp-</code> token with{' '}
              <code>connections:write</code>.
            </p>
            <p>
              <strong>Bot token</strong>OAuth &amp; Permissions → Bot User OAuth
              Token. Copy the <code>xoxb-</code> token after installing the app.
            </p>
          </div>
          <p>
            Use tokens from the same Slack app and workspace. An app from
            another setup may need updated permissions and a fresh install.
          </p>
          <fieldset disabled={Boolean(pending)}>
            <div className="workspace-token-fields">
              <TextField
                id="workspace-app-token"
                label="App token"
                type="password"
                autoComplete="off"
                spellCheck={false}
                error={errors.appToken?.message}
                {...form.register('appToken')}
              />
              <TextField
                id="workspace-bot-token"
                label="Bot token"
                type="password"
                autoComplete="off"
                spellCheck={false}
                error={errors.botToken?.message}
                {...form.register('botToken')}
              />
            </div>
            <p>
              Paste raw tokens or named references such as{' '}
              <code>env:SLACK_APP_TOKEN</code> and{' '}
              <code>env:SLACK_BOT_TOKEN</code>. Saved credentials are never
              shown back.
            </p>
            <SlackTokenGuideDrawer />
            <Button type="submit" disabled={Boolean(pending)}>
              {pending === 'connect'
                ? 'Connecting…'
                : connected
                  ? 'Reconnect workspace'
                  : 'Connect workspace'}
              <Check aria-hidden="true" />
            </Button>
          </fieldset>
        </form>
      </details>
    </>
  );
}
