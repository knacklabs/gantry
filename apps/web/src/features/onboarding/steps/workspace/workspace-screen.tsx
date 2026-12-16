import { useState } from 'react';
import { slack, teams, discord, telegram } from '../../../../assets/providers';
import { OnboardingFooter } from '../../shell/onboarding-footer';

import { rootRoute } from '../../../../app/root-route';
import { Button } from '../../../../ui/primitives/button';
import type { OnboardingScreenProps } from '../registry';
import { WorkspaceConnect } from './workspace-connect';
import { WorkspaceChannels } from './workspace-channels';
import { revealWorkspaceError, useWorkspace } from './use-workspace';
import './workspace.css';

const providers = [
  ['Slack', slack],
  ['Microsoft Teams', teams],
  ['Discord', discord],
  ['Telegram', telegram],
];

export function WorkspaceScreen(props: OnboardingScreenProps) {
  const setup = props.status.setup;
  return (
    <WorkspaceAccount
      key={`${setup?.id}:${setup?.providerAccountId}`}
      {...props}
    />
  );
}

function WorkspaceAccount(props: OnboardingScreenProps) {
  const [search, setSearch] = useState('');
  const [lastJoined, setLastJoined] = useState<string | null>(null);
  return (
    <WorkspaceForm
      search={search}
      setSearch={setSearch}
      lastJoined={lastJoined}
      setLastJoined={setLastJoined}
      key={`${props.status.setup?.id}:${props.status.setup?.version}`}
      {...props}
    />
  );
}
function WorkspaceForm(props: Parameters<typeof useWorkspace>[0]) {
  const { status, navigate } = props;
  const { session } = rootRoute.useRouteContext();
  const state = useWorkspace(props);
  const connected = Boolean(status.setup?.providerAccountId);
  return (
    <section className="workspace-step" aria-labelledby="workspace-title">
      <header className="workspace-heading">
        <h1 id="workspace-title">
          Give {status.agent?.name ?? 'your agent'} a place to work
        </h1>
        <p>
          Create a Slack app with everything preconfigured, then paste its two
          tokens here. Your employee will be ready for the channels you invite
          it to.
        </p>
      </header>
      <div
        className="workspace-providers"
        role="group"
        aria-label="Choose a workspace"
      >
        {providers.map(([name, logo]) => (
          <Button
            key={name}
            type="button"
            variant="outline"
            aria-pressed={name === 'Slack'}
            disabled={name !== 'Slack'}
          >
            <span className="workspace-logo">
              <img alt="" width="14" height="14" src={logo} />
            </span>
            <span className="workspace-provider-name">
              {name}
              {name !== 'Slack' && (
                <span className="text-[10px]">Coming soon</span>
              )}
            </span>
          </Button>
        ))}
      </div>
      <div className="workspace-scroll">
        <WorkspaceConnect state={state} connected={connected} status={status} />
        {connected && <WorkspaceChannels state={state} />}
        {(state.error != null || state.canRetry) && (
          <div className="workspace-error">
            {state.error != null && (
              <p role="alert" ref={revealWorkspaceError}>
                {state.error}
              </p>
            )}
            {state.reauth && (
              <a
                href={
                  session?.mode === 'local'
                    ? '/ui/auth/local/reauthorize'
                    : '/ui/auth/reauthenticate'
                }
                target="_blank"
                rel="noreferrer"
              >
                Sign in again in a new tab
              </a>
            )}
            {state.canRetry && (
              <>
                <p>
                  Return here, review your choices and retry. Nothing is
                  submitted automatically.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={Boolean(state.pending)}
                  onClick={() => void state.retryLast()}
                >
                  {state.retryLabel}
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={Boolean(state.pending)}
              onClick={() => void state.reload()}
            >
              Reload saved progress
            </Button>
          </div>
        )}
        {state.dirty && connected && (
          <p className="workspace-unsaved">
            Connect these changes or reload saved progress before continuing.
          </p>
        )}
      </div>
      <OnboardingFooter
        backDisabled={Boolean(state.pending) || state.dirty}
        disabled={!state.canContinue}
        pending={state.pending === 'confirm'}
        onBack={() => navigate('model')}
        onNext={() => void state.continue()}
      />
    </section>
  );
}
