import {
  ArrowRight,
  CheckCircle2,
  MessageSquare,
  ShieldCheck,
} from 'lucide-react';

import { Button, buttonVariants } from '../../../../ui/primitives/button';
import { Input } from '../../../../ui/primitives/input';
import type { OnboardingScreenProps } from '../registry';
import { useVerification } from './use-verification';
import { canOpenConsole } from './verification-state';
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
    ready,
    expired,
    code,
    busy,
    message,
    failedAction,
    check,
    create,
    project,
  } = useVerification(props);
  const complete = canOpenConsole(status);
  const received = verification?.status === 'inbound_received';
  const failed = verification?.projectionStatus === 'failed';
  const terminal = ready || verification?.status === 'completed';
  const checking = check.isFetching || busy;

  return (
    <section className="verification-step" aria-labelledby="verification-title">
      <header className="verification-heading">
        <h1 id="verification-title">Say Hello</h1>
        <p>
          Send {status.agent?.name ?? 'your employee'} a verification code in{' '}
          {status.conversation?.title ?? 'your Slack conversation'} and wait for
          a real reply.
        </p>
      </header>
      <div className="verification-card" aria-busy={busy}>
        {complete ? (
          <CheckCircle2 className="verification-icon" aria-hidden="true" />
        ) : terminal ? (
          <ShieldCheck className="verification-icon" aria-hidden="true" />
        ) : (
          <MessageSquare className="verification-icon" aria-hidden="true" />
        )}
        <h2>
          {complete
            ? 'Your employee is ready'
            : expired
              ? 'This code is no longer active'
              : ready
                ? 'Slack reply verified'
                : received
                  ? 'Message received'
                  : verification
                    ? 'Waiting for your Slack message'
                    : 'Test the connection'}
        </h2>
        <p role="status" aria-live="polite">
          {complete
            ? 'The Slack reply and runtime update are complete. You can open the Console.'
            : expired
              ? 'Request a new code, then send it in Slack. Your employee and earlier choices are saved.'
              : terminal
                ? failed
                  ? 'The reply is saved, but the runtime update failed. Retry the update to finish setup.'
                  : 'Your reply is saved. Apply the runtime update to finish setup.'
                : received
                  ? 'Your message reached Gantry. Wait for your employee to reply in the same Slack thread.'
                  : verification
                    ? code
                      ? 'Mention your employee with this code. Send it from a person allowed to get replies, and keep the reply in the same thread.'
                      : 'This code is hidden after leaving the screen. Show code again to issue a fresh one, or check for a reply you already sent.'
                    : 'Create a code to confirm that messages reach your employee and it can reply.'}
        </p>
        {code && (
          <div className="verification-code">
            <label htmlFor="verification-code">Verification code</label>
            <Input
              id="verification-code"
              value={code}
              readOnly
              autoComplete="off"
              spellCheck={false}
            />
            <p>
              Expires at{' '}
              {new Intl.DateTimeFormat(undefined, {
                hour: '2-digit',
                minute: '2-digit',
                timeZoneName: 'short',
              }).format(new Date(verification!.expiresAt))}
              .
            </p>
          </div>
        )}
        {check.isError && (
          <div role="alert" className="verification-error">
            <p>
              Reply status could not load. Retry the status check before
              continuing.
            </p>
            <Button
              variant="outline"
              disabled={checking}
              onClick={() => void check.refetch()}
            >
              Retry status check
            </Button>
          </div>
        )}
        {message && (
          <p role="alert" className="verification-error">
            {message}
          </p>
        )}
        {!complete && (
          <div className="verification-actions">
            {failedAction === 'create' && (
              <Button
                disabled={checking}
                onClick={() => void create(false, true)}
              >
                Retry creating code
              </Button>
            )}
            {!verification && !failedAction && (
              <Button disabled={checking} onClick={() => void create(false)}>
                Create verification code
              </Button>
            )}
            {terminal ? (
              <Button
                disabled={checking || check.isError}
                onClick={() => void project()}
              >
                {busy
                  ? 'Updating runtime…'
                  : verification?.status === 'completed'
                    ? 'Check saved completion'
                    : failed
                      ? 'Retry runtime update'
                      : 'Apply runtime update'}
              </Button>
            ) : verification ? (
              <>
                {!expired && (
                  <Button
                    variant="outline"
                    disabled={checking}
                    onClick={() => void check.refetch()}
                  >
                    Check for reply
                  </Button>
                )}
                <Button
                  variant={expired ? 'default' : 'outline'}
                  disabled={checking}
                  onClick={() => void create(true)}
                >
                  Show code again
                </Button>
              </>
            ) : null}
          </div>
        )}
        <p className="verification-note">
          The Console unlocks after a verified Slack reply and a successful
          runtime update.
        </p>
      </div>
      <footer className="verification-footer">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => navigate('assignment')}
        >
          Back
        </Button>
        {complete ? (
          <a href="/ui/" className={buttonVariants()}>
            Open Console <ArrowRight aria-hidden="true" />
          </a>
        ) : (
          <Button disabled>
            Open Console <ArrowRight aria-hidden="true" />
          </Button>
        )}
      </footer>
    </section>
  );
}
