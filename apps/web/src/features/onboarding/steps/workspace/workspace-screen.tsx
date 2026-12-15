import { ArrowLeft, ArrowRight, MessagesSquare } from 'lucide-react';

import { rootRoute } from '../../../../app/root-route';
import { Button } from '../../../../ui/primitives/button';
import type { OnboardingScreenProps } from '../registry';
import { WorkspaceConnect } from './workspace-connect';
import { WorkspaceChannels } from './workspace-channels';
import { useWorkspace, workspaceError } from './use-workspace';
import './workspace.css';

export function WorkspaceScreen(props: OnboardingScreenProps) {
  return (
    <WorkspaceForm
      key={`${props.status.setup?.id}:${props.status.setup?.version}`}
      {...props}
    />
  );
}
function WorkspaceForm(props: OnboardingScreenProps) {
  const { status, navigate } = props;
  const { session } = rootRoute.useRouteContext();
  const state = useWorkspace(props);
  const connected = Boolean(status.setup?.providerAccountId);
  return (
    <section className="workspace-step" aria-labelledby="workspace-title">
      <header className="workspace-heading">
        <h1 id="workspace-title">
          Give {status.agent?.name ?? 'your employee'} a place to work
        </h1>
        <p>Connect Slack, then choose a conversation for your employee.</p>
      </header>
      <div className="workspace-providers" aria-label="Channel providers">
        {['Slack', 'Microsoft Teams', 'Discord', 'Telegram'].map((name) => (
          <Button
            key={name}
            type="button"
            variant="outline"
            aria-pressed={name === 'Slack'}
            disabled={name !== 'Slack'}
          >
            <MessagesSquare aria-hidden="true" />
            {name}
            {name !== 'Slack' && <span>Coming soon</span>}
          </Button>
        ))}
      </div>
      <div className="workspace-scroll">
        <WorkspaceConnect state={state} connected={connected} status={status} />
        {connected && <WorkspaceChannels state={state} />}
        {(state.error != null || state.canRetry) && (
          <div className="workspace-error">
            {state.error != null && (
              <p role="alert">{workspaceError(state.error)}</p>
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
      <footer className="workspace-navigation">
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(state.pending) || state.dirty}
          onClick={() => navigate('model')}
        >
          <ArrowLeft aria-hidden="true" />
          Back
        </Button>
        <Button
          type="button"
          disabled={!state.canContinue}
          onClick={() => void state.continue()}
        >
          Continue
          <ArrowRight aria-hidden="true" />
        </Button>
      </footer>
    </section>
  );
}
