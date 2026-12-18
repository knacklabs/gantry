import { Check, ChevronRight } from 'lucide-react';

import { GantryGridMark } from '../../../../ui/compositions/gantry-logo';
import { Button } from '../../../../ui/primitives/button';
import { CopyButton } from '../../../../ui/primitives/copy-button';
import type { OnboardingScreenProps } from '../registry';
import { useVerification } from './use-verification';
import { canOpenConsole, verificationState } from './verification-state';
import './verification.css';

export function VerificationScreen(props: OnboardingScreenProps) {
  if (!props.status.setup) return null;
  return (
    <SavedVerification
      key={`${props.status.setup.id}:${props.status.setup.version}`}
      {...props}
    />
  );
}

function SavedVerification(props: OnboardingScreenProps) {
  const { status, navigate } = props;
  const {
    verification,
    slackMessage,
    busy,
    error,
    failedAction,
    create,
    project,
  } = useVerification(props);
  const complete = canOpenConsole(status);
  const state = verificationState(
    verification,
    complete,
    !!slackMessage,
    failedAction,
  );
  const alert = complete
    ? null
    : error ||
      (state.retry === 'project' &&
        'Gantry could not finish setup. Retry runtime update.');
  const open = (
    <>
      Open the console <ChevronRight size={15} aria-hidden="true" />
    </>
  );
  return (
    <section className="verification-step" aria-labelledby="verification-title">
      <header className="verification-heading">
        <h1 id="verification-title">
          Ping {status.agent?.name || 'your agent'}
        </h1>
        <p>
          Open the selected Slack conversation and send this exact message from
          the approver account. Gantry waits here until it lands.
        </p>
      </header>
      <div className="onboarding-card onboarding-hello" aria-busy={busy}>
        {(slackMessage || state.preparing) && (
          <div className="onboarding-ping">
            <code>{slackMessage || state.label}</code>
            {slackMessage && (
              <CopyButton
                key={verification?.id}
                value={slackMessage}
                label="Copy"
                size="sm"
                variant="outline"
              />
            )}
          </div>
        )}
        <GantryGridMark size="hero" />
        {!complete && (
          <span className="onboarding-sweep" aria-hidden="true">
            <i />
          </span>
        )}
        <p role="status" aria-live="polite">
          {state.checked && <Check size={16} aria-hidden="true" />}
          {state.label}
        </p>
        {state.retry && (
          <Button
            variant="outline"
            className="onboarding-secondary"
            disabled={busy}
            onClick={state.retry === 'project' ? project : create}
          >
            {state.retry === 'project'
              ? 'Retry runtime update'
              : 'Retry with a new challenge'}
          </Button>
        )}
        {alert && <small role="alert">{alert}</small>}
      </div>
      <footer className="verification-footer">
        <Button
          variant="outline"
          className="onboarding-secondary"
          disabled={busy}
          onClick={() => navigate('assignment')}
        >
          Back
        </Button>
        {complete ? (
          <a href="/ui/" className="onboarding-primary">
            {open}
          </a>
        ) : (
          <Button className="onboarding-primary" disabled>
            {open}
          </Button>
        )}
      </footer>
    </section>
  );
}
