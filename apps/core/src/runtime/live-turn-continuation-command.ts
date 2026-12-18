import type {
  LiveTurnCommand,
  LiveTurnCoordinationRepository,
  LiveTurnLeaseFence,
} from '../domain/ports/live-turns.js';
import type { LiveTurnCommandApplyResult } from './live-turn-command-pump.js';
import type { LiveTurnLocalRunnerHooks } from './live-turn-authority.js';

export async function applyLiveContinuationCommand(
  command: LiveTurnCommand,
  registration:
    | {
        hooks: LiveTurnLocalRunnerHooks | null;
        runId: string;
        fence: LiveTurnLeaseFence;
      }
    | undefined,
  liveTurns: Pick<
    LiveTurnCoordinationRepository,
    'commitInput' | 'markLiveTurnCommandRejected'
  >,
): Promise<LiveTurnCommandApplyResult> {
  const hooks = registration?.hooks;
  if (!hooks) return 'retry';
  const text =
    typeof command.payload.text === 'string' ? command.payload.text : null;
  if (!text) return 'rejected';
  const { messageId, providerRef } = command.payload;
  const message =
    typeof messageId === 'string' &&
    (typeof providerRef === 'string' || providerRef === null)
      ? { messageId, providerRef }
      : undefined;
  const threadId =
    typeof command.payload.threadId === 'string'
      ? command.payload.threadId
      : null;
  const admissionItemId =
    typeof command.payload.admissionItemId === 'string'
      ? command.payload.admissionItemId
      : undefined;
  const commitInput = admissionItemId
    ? async () => {
        const committed = await liveTurns.commitInput({
          consumedBy: `turn:${registration.runId}/command:${command.id}`,
          ids: [admissionItemId],
          fence: registration.fence,
        });
        if (!committed)
          throw new Error('Follow-up input is no longer owned by this turn');
      }
    : undefined;
  if (
    !(await hooks.applyContinuation({
      text,
      ...(message ? { message } : {}),
      commandId: command.id,
      sequence: command.seq,
      threadId,
      ...(commitInput ? { commitInput } : {}),
    }))
  ) {
    return (await releaseLiveContinuationCommand(
      command,
      registration,
      liveTurns,
    ))
      ? 'rejected'
      : 'retry';
  }
  hooks.onContinuationApplied?.();
  return 'applied';
}

/**
 * Reject a continuation the runner can no longer take and return its input for
 * the next turn. The fenced reject goes first so an input is never released
 * after the command was applied.
 */
export async function releaseLiveContinuationCommand(
  command: LiveTurnCommand,
  registration: {
    hooks: LiveTurnLocalRunnerHooks | null;
    runId: string;
    fence: LiveTurnLeaseFence;
  },
  liveTurns: Pick<
    LiveTurnCoordinationRepository,
    'markLiveTurnCommandRejected'
  >,
): Promise<boolean> {
  const rejected = await liveTurns.markLiveTurnCommandRejected({
    id: command.id,
    reason: 'Runner no longer accepts this continuation.',
    fence: registration.fence,
  });
  if (!rejected) return false;
  registration.hooks?.requeueInput?.();
  return true;
}
