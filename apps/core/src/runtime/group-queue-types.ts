import {
  writeCloseSignal,
  writeContinuationInput,
} from './continuation-input.js';
import type { GroupQueuePolicyOptions } from './group-queue-policy.js';
import type { RunnerControlPort } from './runner-control-port.js';

export type QueueKind = 'message' | 'task';
export type RuntimeAdmissionClass =
  | 'interactive'
  | 'interactive_child'
  | 'background'
  | 'maintenance';
export type TaskAdmissionClass = Exclude<RuntimeAdmissionClass, 'interactive'>;

export type ContinuationOptions = {
  threadId?: string | null;
  senderUserIds?: readonly string[] | null;
};

export type ContinuationHandler = (wasIdle: boolean) => void;

export type GroupMessageRunResult = boolean | 'queued_capacity';

export type ProcessMessagesFn = (
  groupJid: string,
) => Promise<GroupMessageRunResult>;

export type ContinuationRunnerControlPort = Pick<
  RunnerControlPort,
  'writeContinuationInput' | 'writeCloseSignal'
>;

export const RUNNER_CONTROL_PORT = Symbol.for('gantry.runnerControlPort');

export const localContinuationRunnerControlPort: ContinuationRunnerControlPort =
  {
    writeContinuationInput: ({
      workspaceFolder,
      text,
      sequence,
      threadId,
      commandId,
      messages,
      renderedText,
    }) =>
      writeContinuationInput(
        workspaceFolder,
        text,
        sequence,
        threadId,
        commandId,
        messages,
        renderedText,
      ),
    writeCloseSignal: ({ workspaceFolder, threadId }) =>
      writeCloseSignal(workspaceFolder, threadId),
  };

export interface QueuedTask {
  id: string;
  kind: QueueKind;
  admissionClass: TaskAdmissionClass;
  groupJid: string;
  fn: () => Promise<void>;
}

export interface GroupStateFields {
  active: boolean;
  idleWaiting: boolean;
  isTaskRun: boolean;
  runningTaskId: string | null;
  pendingMessages: boolean;
  pendingTasks: QueuedTask[];
  runHandle: string | null;
  workspaceFolder: string | null;
  threadId: string | null;
  requiredContinuationUserId: string | null;
  continuationHandler: ContinuationHandler | null;
}

// A successful write wakes an idle runner once. Further input steers that turn.
export function acceptContinuation(
  state: Pick<GroupStateFields, 'idleWaiting' | 'continuationHandler'>,
): void {
  const wasIdle = state.idleWaiting;
  state.idleWaiting = false;
  state.continuationHandler?.(wasIdle);
}

export function isGroupStateIdle(
  state: GroupStateFields & { process: unknown },
): boolean {
  return (
    !state.active &&
    !state.pendingMessages &&
    state.pendingTasks.length === 0 &&
    !state.runningTaskId &&
    !state.process &&
    !state.idleWaiting
  );
}

export interface GroupQueueOptions extends GroupQueuePolicyOptions {
  setTimeoutFn?: typeof setTimeout;
  runnerControlPort?: ContinuationRunnerControlPort;
}
